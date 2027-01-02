# Protected staging review for Win64

Parent `2afd5b42d4c25b0f7fa37697bfe92f26483918e6`.
This is a prerequisite for the launcher owner. Only the frozen Win64 RMI
from [the ABI review](../win-rmi/README.md) and the declaration-only policy
are authenticated by trusted compiled SHA-256 pins. The program produces a
small text receipt marked checked=false. No compiler or payload is executed.

From a trusted checkout in an x64 MSVC developer shell on a fixed NTFS
volume with Python 3.11 or later, use a path without junctions or short names.

    python -I tests/checked-task/win-stage/replay.py

On Linux use python3 and GCC for the portable receipt controls only.

## Contract

Use a trusted local parent and immutable test code. As in the registry store,
exclude hostile same-account writers, privileged actors and remapped volume
roots. Only the test driver creates the owner-only directories. Existing ACLs
are validated without repair. Fixed internal names and owner-only protected
roots are required. Use distinct provider, scratch and output directories.
The caller supplies no file names, alternate data streams or trust hashes.

The component holds directory handles without delete sharing and inspects
the opened objects. Each input is bounded to 64 KiB. Stage verified bytes
in CREATE_NEW files with no sharing. Flush and verify the snapshots via
the same handles. Recheck inputs before publication. Rename by handle
with replacement disabled. On ordinary failure mark only files created by
this invocation for deletion through their original handles. Failure to
mark a temporary file for deletion is fatal. No crash recovery or directory
durability guarantee is provided. Race tests interleave operations at a
fixed barrier. They do not establish arbitrary concurrent writer safety.

## Remaining gates

Before integration, independently authorize the entire SDK and host linker,
including target, CLI, compiler, provider, policy, runtime, objects and role
proof. Bind a private executable staging policy to the actual child creation
and verified linked bytes. This prototype deliberately denies all sharing
on staged files and cannot serve as a process launch path as written.
Keep arbitrary output paths out of scope until their ancestry and NTFS
semantics have separate coverage. Both selectors remain disabled pending
compiler size, callback proof, authenticated launch and consuming cleanup.

## Handoff and qualification limit

The one [Windows 2025 run](https://github.com/Yuuzulight/Runelle/actions/runs/53292201155)
on `91719c350cf3464e8444d31917afacf586036070` failed. Four portable
denials passed. Ten of twelve NTFS cases passed, including hard links,
all three junctions, existing and late destination collisions, changed
source, and input tampering. The inherited directory was correctly refused
as foreign-owned before the expected protected-DACL check. More importantly
the output directory moved while held with attribute-only access. The
positive case stopped before commit. No successful native publication
was established.

The follow-up requests FILE_LIST_DIRECTORY for share checking and reopens
and compares volume and file IDs against held handles before commit.
The race fixture now substitutes a second private directory if a move
succeeds and requires exact identity refusal with both destinations empty.
A separate positive control requires successful receipt publication.
Both the earlier owner refusal and the unprotected DACL refusal are valid
for an inherited directory. The portable checks passed again on Linux.
The corrected 13-case NTFS replay remains **unverified**. The one-shot
workflow is archived as hosted-replay.yml.txt to prevent a second job.

Next verify the corrected replay on Windows before reusing this component.
The commit still uses an absolute destination below a trusted private
parent. A file-ID comparison alone cannot prevent a race after the check.
If an adversarial same-account writer is in scope, require handle-relative
publication and a stronger isolation boundary before promotion. This
review grants no executable or SDK authority.
