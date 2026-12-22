import Workspace from "@/components/Workspace";
import example from "@/data/example.json";
import type { Run } from "@/lib/run";
import { publicMetrics } from "@/server/catalog";

export default function Home() {
  const { result } = (example as unknown as Run).found;
  return <Workspace metrics={publicMetrics} preview={result!} />;
}
