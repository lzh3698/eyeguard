---- MODULE PermissionGate ----
\* EyeGuard 权限/发布门禁有限模型（E-205）。
\* 本模型只检查声明的有限角色/动作策略表在默认拒绝下不出现越权放行，
\* 不证明运行时鉴权实现与策略表逐行一致；实现一致性仍由代码审查、测试与真实请求验证承担。
EXTENDS Naturals, FiniteSets

ROLES == { "anonymous", "user", "admin" }
OPS == { "read", "write", "delete" }
ALLOWED ==
  { <<"anonymous", "read">>,
    <<"user", "read">>, <<"user", "write">>,
    <<"admin", "read">>, <<"admin", "write">>, <<"admin", "delete">> }

VARIABLES role, action, checked, granted

Init == /\ role \in ROLES
        /\ action \in OPS
        /\ checked = FALSE
        /\ granted = FALSE

Next == \/ /\ ~checked
           /\ checked' = TRUE
           /\ granted' = (<<role, action>> \in ALLOWED)
           /\ UNCHANGED <<role, action>>
        \/ /\ checked
           /\ UNCHANGED <<role, action, checked, granted>>

Spec == Init /\ [][Next]_<<role, action, checked, granted>>

TypeOK == /\ role \in ROLES
          /\ action \in OPS
          /\ checked \in BOOLEAN
          /\ granted \in BOOLEAN

\* 任何已检查且被放行的请求必须来自显式白名单（默认拒绝）。
NoPrivilegeEscalation == (checked /\ granted) => (<<role, action>> \in ALLOWED)

\* 匿名角色只允许读取，不存在匿名写入/删除放行。
AnonymousReadOnly == (checked /\ granted /\ role = "anonymous") => action = "read"

\* 删除动作只允许管理员放行。
NoDeleteByNonAdmin == (checked /\ granted /\ action = "delete") => role = "admin"

====
