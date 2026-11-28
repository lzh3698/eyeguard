using UnrealBuildTool;

public class EyeGuardUnrealRealEditorTarget : TargetRules
{
    public EyeGuardUnrealRealEditorTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Editor;
        DefaultBuildSettings = BuildSettingsVersion.V5;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_6;
        ExtraModuleNames.Add("EyeGuardUnrealReal");
    }
}
