import type { Metadata } from "next";
import { Tracker } from "../../../../components/demo/tracker";

export const metadata: Metadata = { title: "Tracker · Outcome Agent" };

export default function TrackerPage() {
  return <Tracker />;
}
