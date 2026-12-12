# 03 · Deficiency workflow state machine

Punch-list items are where field work, accountability, and money meet: a deficiency that is "closed" without proof becomes a callback, and a callback becomes a dispute. This pattern makes the workflow impossible to shortcut.

```
Open -> Assigned -> InRework -> ReadyForVerification -> VerifiedClosed
                       ^                 |
                       +---- Rejected <--+
```

- **Declarative rules**: one table (`RULES`) defines legal source states, target state, and permitted roles for every command. `allowedCommands()` drives which buttons the UI shows from the same table.
- **Assignee-only rework**: only the assigned crew lead (or an Admin) can start or submit rework.
- **Evidence validation**: submission needs at least one after photo and a real note.
- **Separation of duties**: the person who submitted the fix can never verify it, even if they also hold a PM role. There is no Admin bypass.
- **Immutable, hash-chained audit log**: every transition appends a frozen entry chained with FNV-1a. `verifyChain()` finds the first edited, deleted, or reordered entry.

| File | Purpose |
| --- | --- |
| `deficiency.ts` | States, commands, role-gated pure `transition()` |
| `audit-log.ts` | Append-only frozen log with hash chaining and verification |
| `deficiency.test.ts` | 10 tests |
