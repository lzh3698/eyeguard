#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Character.h"
#include "EyeGuardProbeComponent.h"
#include "EyeGuardUnrealRealCharacter.generated.h"

class UCameraComponent;
class USpringArmComponent;
class UStaticMeshComponent;

UCLASS()
class EYEGUARDUNREALREAL_API AEyeGuardUnrealRealCharacter : public ACharacter
{
    GENERATED_BODY()

public:
    AEyeGuardUnrealRealCharacter();

protected:
    virtual void BeginPlay() override;

private:
    UPROPERTY(VisibleAnywhere)
    TObjectPtr<USpringArmComponent> SpringArm;

    UPROPERTY(VisibleAnywhere)
    TObjectPtr<UCameraComponent> Camera;

    UPROPERTY(VisibleAnywhere)
    TObjectPtr<UStaticMeshComponent> PlayerMesh;

    UPROPERTY(VisibleAnywhere)
    TObjectPtr<UEyeGuardProbeComponent> Probe;
};
