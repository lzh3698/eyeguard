#include "EyeGuardUnrealRealGameMode.h"

#include "EyeGuardUnrealRealCharacter.h"
#include "Engine/Engine.h"
#include "GenericPlatform/GenericPlatformMisc.h"
#include "Misc/Time.h"
#include "Ticker.h"

AEyeGuardUnrealRealGameMode::AEyeGuardUnrealRealGameMode()
{
    DefaultPawnClass = AEyeGuardUnrealRealCharacter::StaticClass();
}

void AEyeGuardUnrealRealGameMode::BeginPlay()
{
    Super::BeginPlay();
    if (GEngine != nullptr)
    {
        GEngine->AddOnScreenDebugMessage(
            -1,
            5.0f,
            FColor::Green,
            TEXT("EYEGUARD_UNREAL_RUNNING"));
    }
    const double Deadline = FPlatformTime::Seconds() + 60.0;
    FTSTicker::GetCoreTicker().AddTicker(
        FTickerDelegate::CreateLambda([Deadline](float) -> bool
        {
            if (FPlatformTime::Seconds() >= Deadline)
            {
                FPlatformMisc::RequestExit(false);
                return false;
            }
            return true;
        }));
}
