# 01 · Role-scoped access policy

Every request in a multi-role field platform answers two separate questions: *can this role do this at all?* and *is this resource inside the actor's scope?* This pattern keeps them separate so a denial always names its reason.

- **Role grants** are a declarative table (`ROLE_GRANTS`). A person with more than one role gets the union of grants.
- **Scope**: field supervisors and project managers only reach projects they are staffed on. Accounting and Admin see their whole org. **No role ever crosses an org boundary.**
- **Query push-down**: `projectScope()` returns the filter to apply in SQL, so out-of-scope rows never leave the database.
- **Field-level redaction**: `redact()` removes contract value, unit cost, labor rate and margin keys (recursively) for roles that should not see them. Keys are removed, not nulled, so their existence doesn't leak either.

| File | Purpose |
| --- | --- |
| `policy.ts` | `can()`, role grants, portfolio roles, query scope |
| `redaction.ts` | Field visibility rules and recursive, non-mutating `redact()` |
| `access-policy.test.ts` | 12 tests |
