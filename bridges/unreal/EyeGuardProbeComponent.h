#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "HttpServerRequest.h"
#include "HttpServerResponse.h"
#include "IHttpRouter.h"
#include "EyeGuardProbeComponent.generated.h"

/**
 * EyeGuard UE5 探针组件。挂到玩家 Actor 或关卡管理器上，启用 HTTPServer 后访问
 * http://127.0.0.1:5203/probe。端点只监听回环地址，仅用于本地验收环境。
 */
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

    /** 留空时使用组件所属 Actor 的位置作为玩家位置。 */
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
