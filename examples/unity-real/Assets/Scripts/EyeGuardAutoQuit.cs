using UnityEngine;

namespace EyeGuard
{
    public sealed class EyeGuardAutoQuit : MonoBehaviour
    {
#if !UNITY_WEBGL || UNITY_EDITOR
        private float _deadline;
#endif

        private void Start()
        {
#if !UNITY_WEBGL || UNITY_EDITOR
            _deadline = Time.realtimeSinceStartup + 60f;
#endif
        }

        private void Update()
        {
#if !UNITY_WEBGL || UNITY_EDITOR
            if (Time.realtimeSinceStartup >= _deadline) Application.Quit();
#endif
        }
    }
}
