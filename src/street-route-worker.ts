import { findStreetPath, restoreStreetGraph, type RouteMessage, type RouteResult, type StreetNode } from './street-route';

let nodes: StreetNode[] = [];
self.onmessage = ({ data }: MessageEvent<RouteMessage>) => {
  if ('graph' in data) {
    nodes = restoreStreetGraph(data.graph);
    return;
  }
  const { id, starts, ends, from, to, limits } = data;
  const start = performance.now();
  const path = findStreetPath(starts.map(index => nodes[index]), new Set(ends.map(index => nodes[index])), from, to, limits);
  const result: RouteResult = { id, path, cpuMs: performance.now() - start };
  self.postMessage(result);
};
