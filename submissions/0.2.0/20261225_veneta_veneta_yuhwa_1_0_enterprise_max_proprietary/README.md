# VENETA Yuhwa 1.0 Enterprise Max

Submitted by VENETA Inc. Harness: VENETA. Model details are proprietary and not disclosed.
Inference infrastructure: NVIDIA B200 x8.

- One official run of the 0.2.0 test split (85 cases x 3 trials), submitted whole. It ran as three shards of the same
  configuration on three hosts; the shards' trial folders are merged unchanged and the merged run.json lists the three
  original run ids. Trials cut by infrastructure were retried by NIKA's own retry pass inside the run; no trial was
  rerun afterwards.
- Most changes were built and measured on the dev split; earlier official test runs also informed our choices. No
  test answer file or test case file was used.
- The NIKA checkout carried two small local patches, neither on the code path this run used (a model-routing branch
  for another model family, and an ad-hoc config reader; this run used the release path). The diffs are available to
  the maintainers under NDA.
- This submission fully complies with the NIKA rules. The reported scores are exactly those produced by NIKA's official
  evaluation of this run, unmodified.
- Trajectories are not included. Unverified status accepted.
- Because of intellectual-property considerations around VENETA's recursive-self-improvement-oriented and governance
  capabilities, we request verification under NDA by the maintainers or an independent body they designate. Under NDA
  we will provide all data, on a strict confidentiality basis.
