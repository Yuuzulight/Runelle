# Combined forms and scoped locals

Use combined.json in order, counting from 1. These are independent predictions for the integration of bfa6942 forms with 30f527c locals. No execution evidence is implied. The 23 cases comprise 9 normal returns, one runtime abort and 13 compiler rejections.

Use the params.json convention. An invalid case requires compiler exit 2 and no packaging even on partial stdout. Otherwise require compiler exit 0, then compare the packaged process status and exact stdout hex with empty stdin. Never interpret compiler stdout as the program result.

| Rows | Classification against PR 37 at 09ab49c2 | Expected distinction |
| --- | --- | --- |
| 1-2 | Shared value semantics | Original Point snippet and mutation return 42 and 40. Native stdout is empty. CLI invoke exits 0 and prints 34320a and 34300a respectively. |
| 3-4 | Shared rejection | Wrong field and same-shaped wrong nominal type. PR 37 CLI exits 1 with empty stdout. |
| 5 | Type divergence | Native lt returns Int 1. PR 37 rejects Bool as an Int result. |
| 6 | Unsupported classic syntax in bootstrap | PR 37 accepts the classic Point translation and prints 34320a with status 0. |
| 7-10 | Bootstrap extension | Project into a local, reuse a name after sibling scopes, recreate a loop local, then nest calls inside four mixed arguments. Rows 8 and 9 emit hex 16 and 1516. |
| 11-14 | Bootstrap scope rejection | Formal shadowing, active outer local shadowing, escaped branch local and self-reference. |
| 15-17 | Bootstrap type rejection | Form as Int initializer, projection on scalar local and scalar passed to a form parameter. |
| 18-19 | Local capacity | Sixteen live bindings beside a formal succeed. A seventeenth in a child block fails. |
| 20 | Parameter capacity | Five parameters fail. Row 10 exercises four. |
| 21-22 | Form capacity | Bf is form 32. Adding Bg exceeds the limit. |
| 23 | Runtime fault | Overflow in the initializer aborts with 3 after hex 41. |

Rows 7-23 use bind in pure arts, unsupported by PR 37. Their outcomes cannot establish shared semantics even when both compilers reject. Count parity only after observing matching normalized values or corresponding semantic rejection in both implementations. The coordinator reported prior PR 37 invocation of row 1 only.
