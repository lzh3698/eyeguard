using UnrealBuildTool;

public class EyeGuardProbe : ModuleRules
{
    public EyeGuardProbe(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

        PublicDependencyModuleNames.AddRange(new string[]
        {
            "Core",
            "CoreUObject",
            "Engine",
            "HTTPServer",
            "Json"
        });
    }
}
