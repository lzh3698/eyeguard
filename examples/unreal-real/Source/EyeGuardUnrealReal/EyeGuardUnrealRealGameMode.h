#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "EyeGuardUnrealRealGameMode.generated.h"

UCLASS()
class EYEGUARDUNREALREAL_API AEyeGuardUnrealRealGameMode : public AGameModeBase
{
    GENERATED_BODY()

public:
    AEyeGuardUnrealRealGameMode();

protected:
    virtual void BeginPlay() override;
};
