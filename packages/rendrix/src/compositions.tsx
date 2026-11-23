import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { validateConfig, type VideoConfig } from "./index";

export type InputProps = Record<string, unknown>;
export type CompositionInfo = VideoConfig & { id: string; folder: string[] };
type Entry = { info: CompositionInfo; defaults: InputProps; component: ComponentType<InputProps> };
const Catalog = createContext<{ entries: Map<string, Entry>; folder: string[] } | null>(null);

function useCatalog() {
  const state = useContext(Catalog);
  if (!state) throw new Error("Composition and Folder must be inside the Rendrix root catalog");
  return state;
}
function propsObject(value: unknown, name: string): InputProps {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)
      || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error(name + " must be a plain object");
  }
  return { ...value } as InputProps;
}
export function Composition<P extends object = InputProps>({ id, width, height, fps, durationInFrames, component, defaultProps, ...unsupported }: VideoConfig & {
  id: string; component: ComponentType<P>; defaultProps?: P;
}) {
  const { entries, folder } = useCatalog();
  if (Object.keys(unsupported).length) throw new Error("Unsupported composition fields: " + Object.keys(unsupported).join(", "));
  if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id)) throw new Error("Composition id must contain only letters, digits, or hyphens");
  if (entries.has(id)) throw new Error("Duplicate composition id: " + id);
  if (typeof component !== "function") throw new Error("Composition " + id + " requires a React component");
  const info = { id, width, height, fps, durationInFrames, folder: [...folder] };
  validateConfig({ width, height, fps, durationInFrames });
  entries.set(id, { info, defaults: propsObject(defaultProps, "defaultProps"), component: component as unknown as ComponentType<InputProps> });
  return null;
}
export function Folder({ name, children }: { name: string; children?: ReactNode }) {
  const { entries, folder } = useCatalog();
  if (typeof name !== "string" || !/^[A-Za-z0-9-]+$/.test(name)) throw new Error("Folder name must contain only letters, digits, or hyphens");
  return <Catalog.Provider value={{ entries, folder: [...folder, name] }}>{children}</Catalog.Provider>;
}
export function discoverRoot(Root: ComponentType) {
  const entries = new Map<string, Entry>();
  renderToStaticMarkup(<Catalog.Provider value={{ entries, folder: [] }}><Root /></Catalog.Provider>);
  if (!entries.size) throw new Error("Rendrix root did not declare any compositions");
  return entries;
}
export function selectRoot(Root: ComponentType, id: string | undefined, inputProps: InputProps | undefined) {
  const entries = discoverRoot(Root);
  const entry = id === undefined && entries.size === 1 ? entries.values().next().value : id === undefined ? undefined : entries.get(id);
  if (!entry) throw new Error(id === undefined ? "Choose a composition: " + [...entries.keys()].join(", ") : "Unknown composition: " + id);
  return { ...entry, props: { ...entry.defaults, ...propsObject(inputProps, "inputProps") } };
}
