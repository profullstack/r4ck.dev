-- A CPU read into the GPU field is not a GPU (2026-12-03).
--
-- DediRock's Ryzen servers were stored with gpu_model
-- "AMD Ryzen 9 5950X 16 Cores / 32 Threads 32", so the $79 one ranked
-- fourth-cheapest under "gpu". normalize.js now refuses these on the way in
-- (isCpuModel); this clears the rows already here. A model that also names a
-- graphics card is left alone.
update servers
set summary = replace(summary, 'GPU: ' || gpu_model || ', ', ''),
    tags = array_remove(tags, 'gpu'),
    gpu_model = null,
    gpu_count = null,
    gpu_vram_mb = null
where gpu_model ~* '(ryzen|epyc|threadripper|opteron|xeon|\mcore i[0-9]|\mcpu\M|processor|\mthreads?\M)'
  and gpu_model !~* '(nvidia|geforce|radeon|rtx|gtx|quadro|tesla|instinct)';
