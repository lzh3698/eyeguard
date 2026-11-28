#include "EyeGuardProbeComponent.h"

#include "Camera/PlayerCameraManager.h"
#include "CoreGlobals.h"
#include "Dom/JsonObject.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "GameFramework/PlayerController.h"
#include "HttpServerModule.h"
#include "HttpServerRequest.h"
#include "HttpServerResponse.h"
#include "Kismet/GameplayStatics.h"
#include "Misc/App.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

UEyeGuardProbeComponent::UEyeGuardProbeComponent()
{
    PrimaryComponentTick.bCanEverTick = false;
}

void UEyeGuardProbeComponent::BeginPlay()
{
    Super::BeginPlay();
    FHttpServerModule::Get().StartAllListeners();
    const TSharedPtr<IHttpRouter> Router = FHttpServerModule::Get().GetHttpRouter(Port);
    if (!Router.IsValid())
    {
        UE_LOG(LogTemp, Warning, TEXT("EyeGuard probe could not acquire HTTP router on port %d"), Port);
        return;
    }
    RouteHandle = Router->BindRoute(
        FHttpPath(TEXT("/probe")),
        EHttpServerRequestVerbs::VERB_GET,
        FHttpRequestHandler::CreateUObject(this, &UEyeGuardProbeComponent::HandleProbe));
    bRouteBound = true;
    UE_LOG(LogTemp, Log, TEXT("EyeGuard probe listening on http://127.0.0.1:%d/probe"), Port);
}

void UEyeGuardProbeComponent::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
    if (bRouteBound)
    {
        const TSharedPtr<IHttpRouter> Router = FHttpServerModule::Get().GetHttpRouter(Port);
        if (Router.IsValid())
        {
            Router->UnbindRoute(RouteHandle);
        }
        bRouteBound = false;
    }
    Super::EndPlay(EndPlayReason);
}

bool UEyeGuardProbeComponent::HandleProbe(
    const FHttpServerRequest& Request,
    const FHttpResultCallback& OnComplete)
{
    const TSharedPtr<FJsonObject> Root = BuildSnapshot();
    FString Body;
    const TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Body);
    if (!FJsonSerializer::Serialize(Root.ToSharedRef(), Writer))
    {
        Body = TEXT("{\"error\":\"snapshot serialization failed\"}");
    }
    auto Response = FHttpServerResponse::Create(Body, TEXT("application/json"));
    Response->Headers.Add(TEXT("Cache-Control"), TEXT("no-store"));
    OnComplete(MoveTemp(Response));
    return true;
}

TSharedPtr<FJsonObject> UEyeGuardProbeComponent::BuildSnapshot() const
{
    const TSharedPtr<FJsonObject> Root = MakeShared<FJsonObject>();

    const TSharedPtr<FJsonObject> Marker = MakeShared<FJsonObject>();
    Marker->SetStringField(TEXT("contract"), TEXT("eyeguard.probe-bridge/1"));
    Marker->SetStringField(TEXT("engine"), TEXT("unreal"));
    Marker->SetStringField(TEXT("version"), TEXT("1.0.0"));
    Root->SetObjectField(TEXT("eyeguard_bridge"), Marker);

    const UWorld* World = GetWorld();
    const TSharedPtr<FJsonObject> Scene = MakeShared<FJsonObject>();
    Scene->SetStringField(
        TEXT("name"),
        World != nullptr ? UGameplayStatics::GetCurrentLevelName(World, true) : TEXT("unreal-world"));
    Scene->SetStringField(TEXT("dimension"), Dimension);
    Root->SetObjectField(TEXT("scene"), Scene);

    AActor* Actor = PlayerActor != nullptr ? PlayerActor : GetOwner();
    const FVector PlayerLocation = Actor != nullptr ? Actor->GetActorLocation() : FVector::ZeroVector;
    const TSharedPtr<FJsonObject> Player = MakeShared<FJsonObject>();
    Player->SetNumberField(TEXT("x"), PlayerLocation.X);
    Player->SetNumberField(TEXT("y"), PlayerLocation.Y);
    Player->SetNumberField(TEXT("z"), PlayerLocation.Z);
    Player->SetBoolField(TEXT("visible"), Actor != nullptr && !Actor->IsHidden());
    Root->SetObjectField(TEXT("player"), Player);

    const TSharedPtr<FJsonObject> Camera = MakeShared<FJsonObject>();
    APlayerController* PlayerController = World != nullptr ? World->GetFirstPlayerController() : nullptr;
    FVector CameraLocation = FVector::ZeroVector;
    FRotator CameraRotation = FRotator::ZeroRotator;
    float FieldOfView = 0.0f;
    int32 ViewportWidth = 0;
    int32 ViewportHeight = 0;
    if (PlayerController != nullptr)
    {
        PlayerController->GetPlayerViewPoint(CameraLocation, CameraRotation);
        FieldOfView = PlayerController->PlayerCameraManager != nullptr
            ? PlayerController->PlayerCameraManager->GetFOVAngle()
            : 0.0f;
        PlayerController->GetViewportSize(ViewportWidth, ViewportHeight);
    }
    Camera->SetNumberField(TEXT("x"), CameraLocation.X);
    Camera->SetNumberField(TEXT("y"), CameraLocation.Y);
    Camera->SetNumberField(TEXT("z"), CameraLocation.Z);
    Camera->SetNumberField(TEXT("fov"), FieldOfView);
    Camera->SetNumberField(TEXT("near"), 0.0);
    Camera->SetNumberField(TEXT("far"), 0.0);
    Camera->SetBoolField(TEXT("valid"), PlayerController != nullptr);
    Camera->SetBoolField(TEXT("visible"), PlayerController != nullptr);
    Root->SetObjectField(TEXT("camera"), Camera);

    const TSharedPtr<FJsonObject> Render = MakeShared<FJsonObject>();
    Render->SetNumberField(TEXT("frames"), static_cast<double>(GFrameCounter));
    Render->SetNumberField(TEXT("fps"), FApp::GetDeltaTime() > 0.0 ? 1.0 / FApp::GetDeltaTime() : 0.0);
    Render->SetNumberField(TEXT("width"), ViewportWidth);
    Render->SetNumberField(TEXT("height"), ViewportHeight);
    Root->SetObjectField(TEXT("render"), Render);

    return Root;
}
