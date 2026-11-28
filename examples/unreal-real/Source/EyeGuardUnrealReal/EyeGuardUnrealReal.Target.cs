using UnrealBuildTool;

public class EyeGuardUnrealRealTarget : TargetRules
{
    public EyeGuardUnrealRealTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.V5;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_6;
        ExtraModuleNames.Add("EyeGuardUnrealReal");
    }
}
