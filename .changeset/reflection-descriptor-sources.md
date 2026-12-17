---
"@connectum/reflection": minor
---

Add `Reflection({ files, fileDescriptorSet })` to expose extra schemas and preserve source comments for clients such as `connectum proto sync`. Only pass files and comments that every reflection client may read. Conflicting application schemas prevent startup. Calling `Reflection()` without options keeps the existing behavior.
