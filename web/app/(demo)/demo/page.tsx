import { SAMPLE_JOBS, SAMPLE_PROFILE_IDS, SAMPLE_PROFILE_LABELS, SAMPLE_PROFILES } from "@outcome/core";
import type { Metadata } from "next";
import { DemoFlow } from "../../../components/demo/demo-flow";

export const metadata: Metadata = { title: "Demo · Outcome Agent" };

export default function DemoPage() {
  const samples = SAMPLE_PROFILE_IDS.map((id) => ({ id, label: SAMPLE_PROFILE_LABELS[id], profile: SAMPLE_PROFILES[id] }));
  return <DemoFlow samples={samples} sampleJobCount={SAMPLE_JOBS.length} />;
}
