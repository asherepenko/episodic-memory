import { type Ui } from './cli-ui.js';
import type { SearchResult, MultiConceptResult } from './types.js';
export declare function renderSingleResults(ui: Ui, results: SearchResult[], query: string, repo?: string): void;
export declare function renderMultiResults(ui: Ui, results: MultiConceptResult[], queries: string[], repo?: string): void;
