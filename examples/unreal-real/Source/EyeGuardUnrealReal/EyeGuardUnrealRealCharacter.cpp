#include "EyeGuardUnrealRealCharacter.h"

#include "Camera/CameraComponent.h"
#include "Components/CapsuleComponent.h"
#include "Components/StaticMeshComponent.h"
#include "GameFramework/SpringArmComponent.h"
#include "UObject/ConstructorHelpers.h"

AEyeGuardUnrealRealCharacter::AEyeGuardUnrealRealCharacter()
{
    PrimaryActorTick.bCanEverTick = true;
    GetCapsuleComponent()->InitCapsuleSize(42.0f, 96.0f);

    PlayerMesh = CreateDefaultSubobject<UStaticMeshComponent>(TEXT("PlayerMesh"));
    PlayerMesh->SetupAttachment(GetCapsuleComponent());
    static ConstructorHelpers::FObjectFinder<UStaticMesh> SphereMesh(
        TEXT("/Engine/BasicShapes/Sphere.Sphere"));
    if (SphereMesh.Succeeded)
    {
        PlayerMesh->SetStaticMesh(SphereMesh.Object);
    }
    PlayerMesh->SetRelativeLocation(FVector(0.0f, 0.0f, -50.0f));
    PlayerMesh->SetWorldScale3D(FVector(0.55f, 0.55f, 0.55f));

    SpringArm = CreateDefaultSubobject<USpringArmComponent>(TEXT("SpringArm"));
    SpringArm->SetupAttachment(GetCapsuleComponent());
    SpringArm->TargetArmLength = 500.0f;
    SpringArm->SocketOffset = FVector(0.0f, 80.0f, 180.0f);
    SpringArm->SetRelativeRotation(FRotator(-20.0f, 0.0f, 0.0f));

    Camera = CreateDefaultSubobject<UCameraComponent>(TEXT("Camera"));
    Camera->SetupAttachment(SpringArm, USpringArmComponent::SocketName);
    Camera->bUsePawnControlRotation = true;

    Probe = CreateDefaultSubobject<UEyeGuardProbeComponent>(TEXT("EyeGuardProbe"));
    Probe->Dimension = TEXT("3d");
    Probe->PlayerActor = this;
}

void AEyeGuardUnrealRealCharacter::BeginPlay()
{
    Super::BeginPlay();
    SetActorLocation(FVector(0.0f, 0.0f, 100.0f));
}
