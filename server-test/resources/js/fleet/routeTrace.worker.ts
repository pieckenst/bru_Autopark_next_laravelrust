import { trace, type TraceRequest, type Traces } from './routeTrace';
self.onmessage = ({ data: { graph, lines } }: MessageEvent<TraceRequest>) => {
    const traces: Traces = {};
    for (const line of lines) traces[line.id] = trace(graph, line.names);
    self.postMessage(traces);
};
