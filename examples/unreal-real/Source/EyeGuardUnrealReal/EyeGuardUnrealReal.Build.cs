using UnrealBuildTool;

public class EyeGuardUnrealReal : ModuleRules
{
    public EyeGuardUnrealReal(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new string[]
        {
            "Core",
            "CoreUObject",
            "Engine",
            "InputCore",
            "EyeGuardProbe"
        });
    }
}
