using System;
using System.Globalization;
using System.Text;
using System.Threading;
using UnityEngine;
using UnityEngine.SceneManagement;
#if !UNITY_WEBGL || UNITY_EDITOR
using System.Net;
using System.Net.Sockets;
#endif
#if UNITY_WEBGL && !UNITY_EDITOR
using System.Runtime.InteropServices;
#endif

namespace EyeGuard
{
    [Serializable]
    public class EyeGuardBridgeMarker
    {
        public string contract;
        public string engine;
        public string version;
    }

    [Serializable]
    public class EyeGuardSceneInfo
    {
        public string name;
        public string dimension;
    }

    [Serializable]
    public class EyeGuardPlayerInfo
    {
        public float x;
        public float y;
        public float z;
        public bool visible;
        public string animation;
    }

    [Serializable]
    public class EyeGuardCameraInfo
    {
        public float x;
        public float y;
        public float z;
        public float fov;
        public float near;
        public float far;
        public bool valid;
        public bool visible;
    }

    [Serializable]
    public class EyeGuardRenderInfo
    {
        public int frames;
        public float fps;
        public int width;
        public int height;
    }

    [Serializable]
    public class EyeGuardSnapshot
    {
        public EyeGuardBridgeMarker eyeguard_bridge;
        public EyeGuardSceneInfo scene;
        public EyeGuardPlayerInfo player;
        public EyeGuardCameraInfo camera;
        public EyeGuardRenderInfo render;
    }

    /// <summary>
    /// EyeGuard Unity 探针：WebGL 推送到 window.__EYEGUARD_PROBE__，原生构建暴露
    /// http://127.0.0.1:5203/probe。扩展骨骼、材质或导航字段时，在 EyeGuardSnapshot
    /// 中增加 [Serializable] 字段并在此赋值即可。
    /// </summary>
    public class EyeGuardProbe : MonoBehaviour
    {
        public string dimension = "3d";
        public Transform player;
        public Animator playerAnimator;
        public Camera probeCamera;

        [Header("Endpoint")]
        public bool httpEnabled = true;
        public int httpPort = 5203;

        [Header("WebGL")]
        public bool webEnabled = true;

        [Range(20f, 2000f)]
        public float publishIntervalMs = 100f;

        private EyeGuardSnapshot _snapshot;
        private readonly object _jsonGate = new object();
        private string _json = "{}";
        private float _nextPublish;

#if !UNITY_WEBGL || UNITY_EDITOR
        private TcpListener _listener;
        private Thread _listenerThread;
        private volatile bool _running;
#endif

        private void Awake()
        {
            _snapshot = new EyeGuardSnapshot
            {
                eyeguard_bridge = new EyeGuardBridgeMarker
                {
                    contract = "eyeguard.probe-bridge/1",
                    engine = "unity",
                    version = "1.0.0"
                },
                scene = new EyeGuardSceneInfo(),
                player = new EyeGuardPlayerInfo(),
                camera = new EyeGuardCameraInfo(),
                render = new EyeGuardRenderInfo()
            };
            Publish();
        }

        private void OnEnable()
        {
#if !UNITY_WEBGL || UNITY_EDITOR
            StartHttp();
#endif
        }

        private void OnDisable()
        {
#if !UNITY_WEBGL || UNITY_EDITOR
            StopHttp();
#endif
        }

        private void Update()
        {
            if (Time.unscaledTime * 1000f < _nextPublish) return;
            _nextPublish = Time.unscaledTime * 1000f + publishIntervalMs;
            Publish();
        }

        private void Publish()
        {
            var transformToRead = player != null ? player : transform;
            var position = transformToRead.position;
            var animator = playerAnimator != null ? playerAnimator : transformToRead.GetComponentInChildren<Animator>();
            var cameraToRead = probeCamera != null ? probeCamera : Camera.main;

            _snapshot.scene.name = SceneManager.GetActiveScene().name;
            _snapshot.scene.dimension = dimension;

            _snapshot.player.x = position.x;
            _snapshot.player.y = position.y;
            _snapshot.player.z = position.z;
            _snapshot.player.visible = IsVisible(transformToRead);
            _snapshot.player.animation = ReadAnimation(animator);

            _snapshot.camera.valid = cameraToRead != null;
            _snapshot.camera.visible = cameraToRead != null && cameraToRead.enabled && cameraToRead.gameObject.activeInHierarchy;
            if (cameraToRead != null)
            {
                var cameraPosition = cameraToRead.transform.position;
                _snapshot.camera.x = cameraPosition.x;
                _snapshot.camera.y = cameraPosition.y;
                _snapshot.camera.z = cameraPosition.z;
                _snapshot.camera.fov = cameraToRead.fieldOfView;
                _snapshot.camera.near = cameraToRead.nearClipPlane;
                _snapshot.camera.far = cameraToRead.farClipPlane;
            }

            _snapshot.render.frames = Time.frameCount;
            _snapshot.render.fps = Time.unscaledDeltaTime > 0f ? 1f / Time.unscaledDeltaTime : 0f;
            _snapshot.render.width = Screen.width;
            _snapshot.render.height = Screen.height;

            var json = JsonUtility.ToJson(_snapshot);
            lock (_jsonGate)
            {
                _json = json;
            }
#if UNITY_WEBGL && !UNITY_EDITOR
            if (webEnabled) EyeGuardBridgePush(json);
#endif
        }

        private static bool IsVisible(Transform target)
        {
            if (target == null || !target.gameObject.activeInHierarchy) return false;
            var renderer = target.GetComponentInChildren<Renderer>();
            return renderer == null || renderer.enabled;
        }

        private static string ReadAnimation(Animator animator)
        {
            if (animator == null) return string.Empty;
            var clips = animator.GetCurrentAnimatorClipInfo(0);
            if (clips == null || clips.Length == 0) return string.Empty;
            return clips[0].clip != null ? clips[0].clip.name : string.Empty;
        }

#if UNITY_WEBGL && !UNITY_EDITOR
        [DllImport("__Internal")]
        private static extern void EyeGuardBridgePush(string json);
#endif

#if !UNITY_WEBGL || UNITY_EDITOR
        private void StartHttp()
        {
            if (!httpEnabled || _running) return;
            try
            {
                _listener = new TcpListener(IPAddress.Loopback, httpPort);
                _listener.Start();
                _running = true;
                _listenerThread = new Thread(ListenLoop)
                {
                    IsBackground = true,
                    Name = "EyeGuardProbeHttp"
                };
                _listenerThread.Start();
                Debug.Log($"EyeGuard probe listening on http://127.0.0.1:{httpPort}/probe");
            }
            catch (Exception error)
            {
                Debug.LogWarning($"EyeGuard probe endpoint failed to start: {error.Message}");
                StopHttp();
            }
        }

        private void StopHttp()
        {
            _running = false;
            try
            {
                _listener?.Stop();
            }
            catch (Exception)
            {
                // 已停止的监听器无需处理。
            }
            _listener = null;
            if (_listenerThread != null && _listenerThread.IsAlive)
            {
                _listenerThread.Join(500);
            }
            _listenerThread = null;
        }

        private void ListenLoop()
        {
            while (_running)
            {
                try
                {
                    using (var client = _listener.AcceptTcpClient())
                    {
                        client.ReceiveTimeout = 1500;
                        using (var stream = client.GetStream())
                        {
                            var requestBuffer = new byte[4096];
                            var read = stream.Read(requestBuffer, 0, requestBuffer.Length);
                            var request = read > 0 ? Encoding.UTF8.GetString(requestBuffer, 0, read) : string.Empty;
                            var isProbe = request.StartsWith("GET /probe", StringComparison.Ordinal);
                            string body;
                            if (isProbe)
                            {
                                lock (_jsonGate)
                                {
                                    body = _json;
                                }
                            }
                            else
                            {
                                body = "{\"error\":\"not found\"}";
                            }
                            var status = isProbe ? "200 OK" : "404 Not Found";
                            var bodyBytes = Encoding.UTF8.GetBytes(body);
                            var header = string.Format(
                                CultureInfo.InvariantCulture,
                                "HTTP/1.1 {0}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {1}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                                status,
                                bodyBytes.Length);
                            var headerBytes = Encoding.UTF8.GetBytes(header);
                            stream.Write(headerBytes, 0, headerBytes.Length);
                            stream.Write(bodyBytes, 0, bodyBytes.Length);
                        }
                    }
                }
                catch (SocketException)
                {
                    if (!_running) break;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                catch (Exception error)
                {
                    if (!_running) break;
                    Debug.LogWarning($"EyeGuard probe request failed: {error.Message}");
                }
            }
        }
#endif
    }
}
