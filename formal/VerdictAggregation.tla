---- MODULE VerdictAggregation ----
\* EyeGuard 三态结论聚合的有限模型（OPT-L2-3）。
\* 本模型镜像 src/verdict/engine.ts 的 worst()/combineVerdicts() 语义：
\* pass < needs_review < blocked，聚合结果取最大值。
\* 它证明的是「声明的有限聚合模型」不存在某类缺陷，不证明 TypeScript
\* 实现与模型逐行一致；实现一致性仍由单测与端到端验收承担。
EXTENDS Naturals, FiniteSets

Verdicts == {"pass", "needs_review", "blocked"}

Rank(v) == CASE v = "pass" -> 0
              [] v = "needs_review" -> 1
              [] OTHER -> 2

Max(a, b) == IF Rank(a) >= Rank(b) THEN a ELSE b

VARIABLES results, processed, combined

Init == /\ results \in SUBSET Verdicts
        /\ processed = {}
        /\ combined = "pass"

Next == \/ \E v \in (results \ processed):
             /\ processed' = processed \cup {v}
             /\ combined' = Max(combined, v)
             /\ results' = results
        \/ (processed = results /\ UNCHANGED <<results, processed, combined>>)

Spec == Init /\ [][Next]_<<results, processed, combined>>

\* 状态变量始终落在声明的有限域内。
TypeOK == /\ results \subseteq Verdicts
          /\ processed \subseteq results
          /\ combined \in Verdicts

\* 只要任一输入是 blocked，聚合结果必为 blocked（不存在假通过）。
NoFalsePass == (processed = results) =>
                 ("blocked" \in results => combined = "blocked")

\* 没有 blocked 但存在 needs_review 时，不允许静默降为 pass。
NoSilentNeedsReview == (processed = results) =>
                         (("blocked" \notin results /\ "needs_review" \in results)
                          => combined = "needs_review")

\* 聚合结果只能来自输入集合或初始的 pass。
OnlyFromResults == combined \in (results \cup {"pass"})

====
