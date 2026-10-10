import type { Plugin } from 'vite';
export interface RuntimeLicense { name: string; version: string; license: string; location: string; redistributed: boolean; notices: string[]; additionalLicenses?: string[] }
export function auditRuntime(root?: string, options?: { bundleLocations?: string[] }): { schemaVersion: 1; ok: true; projectLicense: string; packages: RuntimeLicense[] };
export function runtimeInventoryPlugin(root?: string): Plugin;
