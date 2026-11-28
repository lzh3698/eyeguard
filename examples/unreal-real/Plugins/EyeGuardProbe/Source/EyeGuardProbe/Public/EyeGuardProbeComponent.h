#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "GameFramework/Actor.h"
#include "HttpServerRequest.h"
#include "HttpServerResponse.h"
#include "IHttpRouter.h"
#include "EyeGuardProbeComponent.generated.h"

UCLASS(ClassGroup = (EyeGuard), meta = (BlueprintSpawnableComponent))
class EYEGUARDPROBE_API UEyeGuardProbeComponent : public UActorComponent
{
    GENERATED_BODY()

public:
    UEyeGuardProbeComponent();

    UPROPERTY(EditAnywhere, Category = "EyeGuard")
    int32 Port = 5203;

    UPROPERTY(EditAnywhere, Category = "EyeGuard")
    FString Dimension = TEXT("3d");

    UPROPERTY(EditAnywhere, Category = "EyeGuard")
    AActor* PlayerActor = nullptr;

    virtual void BeginPlay() override;
    virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;

private:
    bool HandleProbe(const FHttpServerRequest& Request, const FHttpResultCallback& OnComplete);
    TSharedPtr<FJsonObject> BuildSnapshot() const;

    FHttpRouteHandle RouteHandle;
    bool bRouteBound = false;
};
