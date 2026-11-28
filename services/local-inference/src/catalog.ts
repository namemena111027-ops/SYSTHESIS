/**
 * Allowlisted local model catalog. Only these entries can be downloaded through the
 * admin API (no arbitrary URLs → no SSRF / supply-chain surprises). Each entry
 * records its licence so the UI can show it next to the model.
 *
 * SHA-256 values were computed in this repository's development environment from
 * the files served at `url` on 2026-11-28. A mismatch aborts the download.
 */
export interface CatalogEntry {
  id: string;
  displayName: string;
  vendor: string;
  file: string;
  url: string;
  sha256: string;
  sizeBytes: number;
  license: string;
  licenseUrl: string;
  contextSize: number;
  notes: string;
}

export const CATALOG: CatalogEntry[] = [
  {
    id: "llama-3.2-1b-instruct",
    displayName: "Llama 3.2 1B Instruct (Q4_K_M)",
    vendor: "Meta",
    file: "Llama-3.2-1B-Instruct-Q4_K_M.gguf",
    url: "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf",
    sha256: "6f85a640a97cf2bf5b8e764087b1e83da0fdb51d7c9fab7d0fece9385611df83",
    sizeBytes: 807694464,
    license: "Llama 3.2 Community License",
    licenseUrl: "https://www.llama.com/llama3_2/license/",
    contextSize: 8192,
    notes: "Built with Llama. Community GGUF quantisation of Meta's open weights; small model — expect limited reasoning.",
  },
  {
    id: "qwen2.5-0.5b-instruct",
    displayName: "Qwen2.5 0.5B Instruct (Q4_K_M)",
    vendor: "Alibaba Qwen",
    file: "qwen2.5-0.5b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf",
    sha256: "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db",
    sizeBytes: 491400032,
    license: "Apache-2.0",
    licenseUrl: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct/blob/main/LICENSE",
    contextSize: 8192,
    notes: "Official Qwen GGUF. Very small and fast; useful as a second independent local model for Council mode.",
  },
];
