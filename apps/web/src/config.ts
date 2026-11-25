/** API base URL. Empty = same origin (Vite dev/preview proxy forwards /api to the Node server). */
export const API_BASE: string = (import.meta.env?.VITE_API_URL as string | undefined) ?? '';
