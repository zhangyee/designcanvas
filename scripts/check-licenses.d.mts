import type { Plugin } from 'vite';
export interface RuntimeLicense { name: string; version: string; license: string; location: string; redistributed: boolean; notices: string[]; additionalLicenses?: string[] }
/** Omitted bundleLocations reads generated inventories; explicit locations (including []) replace them. The installed runtime closure is always audited. */
export function auditRuntime(root?: string, options?: { bundleLocations?: string[] }): { schemaVersion: 1; ok: true; projectLicense: string; packages: RuntimeLicense[] };
export function runtimeInventoryPlugin(root?: string): Plugin;
