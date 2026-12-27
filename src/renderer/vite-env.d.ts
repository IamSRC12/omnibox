/// <reference types="vite/client" />
import type { OmniBoxAPI } from '../shared/ipc-schema';

declare global {
  interface Window {
    omnibox: OmniBoxAPI;
  }
}

export {};
