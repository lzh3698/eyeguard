mergeInto(LibraryManager.library, {
  EyeGuardBridgePush: function (jsonPtr) {
    try {
      var data = JSON.parse(UTF8ToString(jsonPtr));
      if (!data.eyeguard_bridge) {
        data.eyeguard_bridge = {
          contract: 'eyeguard.probe-bridge/1',
          engine: 'unity',
          version: '1.0.0'
        };
      }
      window.__EYEGUARD_PROBE_STATE__ = data;
      window.__EYEGUARD_PROBE__ = function () {
        return window.__EYEGUARD_PROBE_STATE__;
      };
    } catch (error) {
      window.__EYEGUARD_PROBE_ERROR__ = String(error);
    }
  }
});
