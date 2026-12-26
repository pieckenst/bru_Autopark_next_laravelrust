import { expect, it } from 'vite-plus/test';
import { trace, type BusGraph } from './routeTrace';

it('выбирает проезжаемую площадку, если кратчайший подход к соседней заходит в тупик', () => {
    const graph: BusGraph = {
        dates: [],
        excluded: 0,
        edges: [
            [[0, 0], 0, [1, 2]],
            [[0.001, 0], 1, []],
            [[0.001, 0.001], 2, [3]],
            [[0.002, 0.001], 3, []],
        ],
        matches: {
            а: [[0, [0, 0], 'a']],
            б: [
                [1, [0.001, 0], 'near'],
                [2, [0.001, 0.001], 'through'],
            ],
            в: [[3, [0.002, 0.001], 'c']],
        },
    };
    expect(trace(graph, ['А', 'Б'])[0].end).toBe('near');
    const chain = trace(graph, ['А', 'Б', 'В']);
    expect(chain.map((l) => [l.start, l.end])).toEqual([
        ['a', 'through'],
        ['through', 'c'],
    ]);
    expect(chain[0].points.at(-1)).toEqual(chain[1].points[0]);
    expect(trace(graph, ['А', 'Б', 'В'], 130)).toHaveLength(1);
    graph.edges[2][2] = [];
    expect(trace(graph, ['А', 'Б', 'В'])).toHaveLength(1);
});
