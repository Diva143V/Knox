import { useEffect, useState } from 'react';
import { createKnoxBridge, type ProjectGraphPayload } from './services/bridge';

const bridge = createKnoxBridge();

export function App() {
  const [graph, setGraph] = useState<ProjectGraphPayload | null>(null);

  useEffect(() => {
    void (async () => {
      const projectKey = await bridge.getProjectKey();
      const data = await bridge.loadProjectGraph(projectKey);
      setGraph(data);
    })();
  }, []);

  return (
    <main className="min-h-screen bg-[#0d1117] text-[#e6edf3] p-6">
      <h1 className="text-lg font-semibold">Knox Decision Intelligence</h1>
      <p className="text-sm text-slate-400">
        {graph
          ? `${graph.decisions.length} decisions · ${graph.relations.length} relations · ${graph.roster.length} roster members`
          : 'Loading project graph…'}
      </p>
    </main>
  );
}
