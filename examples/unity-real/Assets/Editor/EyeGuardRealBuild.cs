using System;
using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

namespace EyeGuard
{
    public static class EyeGuardRealBuild
    {
        private const string ScenePath = "Assets/Scenes/EyeGuardReal.unity";

        public static void Prepare()
        {
            Directory.CreateDirectory(Path.Combine(Application.dataPath, "Scenes"));
            var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);

            var cameraObject = new GameObject("Main Camera");
            cameraObject.tag = "MainCamera";
            var camera = cameraObject.AddComponent<Camera>();
            camera.transform.position = new Vector3(0f, 2.5f, -6f);
            camera.transform.LookAt(new Vector3(0f, 1f, 0f));
            camera.clearFlags = CameraClearFlags.SolidColor;
            camera.backgroundColor = new Color(0.08f, 0.12f, 0.20f);
            camera.fieldOfView = 60f;

            var lightObject = new GameObject("Directional Light");
            var light = lightObject.AddComponent<Light>();
            light.type = LightType.Directional;
            light.intensity = 1.1f;
            lightObject.transform.rotation = Quaternion.Euler(45f, -30f, 0f);

            var floor = GameObject.CreatePrimitive(PrimitiveType.Plane);
            floor.name = "Floor";
            floor.transform.position = new Vector3(0f, 0f, 0f);
            floor.GetComponent<Renderer>().sharedMaterial = CreateMaterial("Floor Material", new Color(0.18f, 0.22f, 0.30f));

            var player = GameObject.CreatePrimitive(PrimitiveType.Cube);
            player.name = "EyeGuard Player";
            player.transform.position = new Vector3(0f, 1f, 0f);
            player.GetComponent<Renderer>().sharedMaterial = CreateMaterial("Player Material", new Color(0.12f, 0.72f, 0.48f));

            var probe = player.AddComponent<EyeGuardProbe>();
            probe.dimension = "3d";
            probe.player = player.transform;
            probe.probeCamera = camera;
            probe.httpPort = 5203;
            probe.publishIntervalMs = 100f;

            var autoQuit = new GameObject("EyeGuard Auto Quit").AddComponent<EyeGuardAutoQuit>();

            EditorSceneManager.SaveScene(scene, ScenePath);
            EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(ScenePath, true) };
            ConfigurePlayer();
            AssetDatabase.SaveAssets();
            Debug.Log($"EYEGUARD_UNITY_PREPARED scene={ScenePath} player=({player.transform.position.x},{player.transform.position.y},{player.transform.position.z}) autoQuit={autoQuit != null}");
        }

        public static void BuildWindows()
        {
            Prepare();
            var output = Path.Combine(ProjectRoot(), "build", "windows", "EyeGuardUnityReal.exe");
            RunBuild(BuildTarget.StandaloneWindows64, output, "windows");
        }

        public static void BuildWebGL()
        {
            Prepare();
            var output = Path.Combine(ProjectRoot(), "build", "web");
            RunBuild(BuildTarget.WebGL, output, "webgl");
        }

        private static void ConfigurePlayer()
        {
            PlayerSettings.companyName = "EyeGuard";
            PlayerSettings.productName = "EyeGuard Unity Real";
            PlayerSettings.defaultScreenWidth = 960;
            PlayerSettings.defaultScreenHeight = 640;
            PlayerSettings.fullScreenMode = FullScreenMode.Windowed;
            PlayerSettings.runInBackground = true;
            PlayerSettings.colorSpace = ColorSpace.Gamma;
            PlayerSettings.SetGraphicsAPIs(BuildTarget.StandaloneWindows64, new[] { GraphicsDeviceType.Direct3D11 });
            PlayerSettings.SetGraphicsAPIs(BuildTarget.WebGL, new[] { GraphicsDeviceType.OpenGLES3 });
            PlayerSettings.WebGL.compressionFormat = WebGLCompressionFormat.Disabled;
            PlayerSettings.WebGL.memorySize = 256;
            PlayerSettings.WebGL.dataCaching = true;
            EditorUserBuildSettings.development = false;
            EditorUserBuildSettings.buildAppBundle = false;
        }

        private static Material CreateMaterial(string name, Color color)
        {
            var shader = Shader.Find("Standard");
            if (shader == null) throw new InvalidOperationException("Unity Standard shader is unavailable");
            var directory = Path.Combine(Application.dataPath, "Materials");
            Directory.CreateDirectory(directory);
            var assetPath = $"Assets/Materials/{name}.mat";
            var material = AssetDatabase.LoadAssetAtPath<Material>(assetPath);
            if (material == null)
            {
                material = new Material(shader) { name = name };
                AssetDatabase.CreateAsset(material, assetPath);
            }
            else
            {
                material.shader = shader;
                EditorUtility.SetDirty(material);
            }
            material.color = color;
            AssetDatabase.SaveAssets();
            return material;
        }

        private static void RunBuild(BuildTarget target, string output, string label)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(output));
                var report = BuildPipeline.BuildPlayer(EditorBuildSettings.scenes, output, target, BuildOptions.None);
                var result = report.summary.result;
                if (result != BuildResult.Succeeded)
                {
                    Debug.LogError($"EYEGUARD_UNITY_BUILD_FAILED target={target} result={result} totalErrors={report.summary.totalErrors}");
                    EditorApplication.Exit(1);
                    return;
                }
                var outputInfo = File.Exists(output)
                    ? $"size={new FileInfo(output).Length}"
                    : $"files={Directory.GetFiles(output, "*", SearchOption.AllDirectories).Length}";
                Debug.Log($"EYEGUARD_UNITY_BUILD_OK target={target} output={output} {outputInfo} totalWarnings={report.summary.totalWarnings}");
                EditorApplication.Exit(0);
            }
            catch (Exception error)
            {
                Debug.LogError($"EYEGUARD_UNITY_BUILD_EXCEPTION target={target}: {error}");
                EditorApplication.Exit(1);
            }
        }

        private static string ProjectRoot()
        {
            return Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
        }
    }
}
