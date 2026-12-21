import { describe, it, expect, beforeEach } from "bun:test";
import { handleWriteComponentPropsRequest as handle } from "./write-component-props";

let mockNodes: Record<string, any>;
let commitUndoCalled: boolean;
let combined: any;

const req = (type: string, nodeIds?: string[], params?: any) => ({
  type,
  requestId: "req-1",
  nodeIds: nodeIds ?? [],
  params: params ?? {},
});

const makeComponent = (id: string, name: string, variantProperties?: any) => {
  const c: any = { id, name, type: "COMPONENT", key: `key-${id}`, variantProperties, parent: { id: "0:1", type: "PAGE" } };
  c.createInstance = () => ({ id: `i:${id}`, name, type: "INSTANCE", x: 0, y: 0 });
  return c;
};

beforeEach(() => {
  commitUndoCalled = false;
  mockNodes = {};
  combined = null;
  (globalThis as any).figma = {
    currentPage: { id: "0:1", type: "PAGE", appendChild: () => {} },
    getNodeByIdAsync: async (id: string) => mockNodes[id] ?? null,
    combineAsVariants: (nodes: any[], parent: any) => {
      combined = { nodes, parent };
      return { id: "9:9", name: "Set", type: "COMPONENT_SET", children: nodes };
    },
    commitUndo: () => { commitUndoCalled = true; },
  };
});

describe("combine_as_variants", () => {
  it("combines components into a set and names it", async () => {
    mockNodes["1:1"] = makeComponent("1:1", "A", { Size: "S" });
    mockNodes["1:2"] = makeComponent("1:2", "B", { Size: "L" });
    const res = await handle(req("combine_as_variants", ["1:1", "1:2"], { name: "Button" }));
    expect(combined.parent.id).toBe("0:1");
    expect(res?.data.id).toBe("9:9");
    expect(res?.data.name).toBe("Button");
    expect(res?.data.variants.length).toBe(2);
    expect(commitUndoCalled).toBe(true);
  });

  it("rejects non-components", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "FRAME" };
    await expect(handle(req("combine_as_variants", ["1:1"]))).rejects.toThrow("not a COMPONENT");
  });

  it("requires nodeIds", async () => {
    await expect(handle(req("combine_as_variants", []))).rejects.toThrow("nodeIds is required");
  });
});

describe("add_component_property", () => {
  it("adds a boolean property and returns the full name", async () => {
    const calls: any[] = [];
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT", componentPropertyDefinitions: {}, addComponentProperty: (...a: any[]) => { calls.push(a); return "Show#1:0"; } };
    const res = await handle(req("add_component_property", ["1:1"], { name: "Show", type: "BOOLEAN", defaultValue: true }));
    expect(res?.data.propertyName).toBe("Show#1:0");
    expect(calls[0]).toEqual(["Show", "BOOLEAN", true]);
    expect(commitUndoCalled).toBe(true);
  });

  it("resolves node ids in preferredValues to keys", async () => {
    const calls: any[] = [];
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT", addComponentProperty: (...a: any[]) => { calls.push(a); return "Icon#2:0"; } };
    mockNodes["2:2"] = makeComponent("2:2", "Icon");
    mockNodes["2:3"] = makeComponent("2:3", "Default");
    await handle(req("add_component_property", ["1:1"], { name: "Icon", type: "INSTANCE_SWAP", defaultValue: "2:3", preferredValues: [{ key: "2:2" }] }));
    expect(calls[0][3]).toEqual({ preferredValues: [{ type: "COMPONENT", key: "key-2:2" }] });
  });

  it("rejects VARIANT on a plain component", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT" };
    await expect(handle(req("add_component_property", ["1:1"], { name: "S", type: "VARIANT", defaultValue: "a" }))).rejects.toThrow("COMPONENT_SET");
  });

  it("rejects non-component nodes and bad types", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "FRAME" };
    await expect(handle(req("add_component_property", ["1:1"], { name: "x", type: "TEXT", defaultValue: "a" }))).rejects.toThrow("not a COMPONENT");
    mockNodes["1:2"] = { id: "1:2", type: "COMPONENT" };
    await expect(handle(req("add_component_property", ["1:2"], { name: "x", type: "NOPE", defaultValue: "a" }))).rejects.toThrow("type must be one of");
  });
});

describe("edit/delete_component_property", () => {
  it("edits and returns the new name", async () => {
    const calls: any[] = [];
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT_SET", componentPropertyDefinitions: { "Text#3:0": { type: "TEXT" } }, editComponentProperty: (...a: any[]) => { calls.push(a); return "Label#3:0"; } };
    const res = await handle(req("edit_component_property", ["1:1"], { propertyName: "Text#3:0", name: "Label", defaultValue: "Hi" }));
    expect(calls[0]).toEqual(["Text#3:0", { name: "Label", defaultValue: "Hi" }]);
    expect(res?.data.propertyName).toBe("Label#3:0");
  });

  it("requires something to change", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT", componentPropertyDefinitions: { a: { type: "TEXT" } } };
    await expect(handle(req("edit_component_property", ["1:1"], { propertyName: "a" }))).rejects.toThrow("at least one");
  });

  it("deletes a property", async () => {
    const calls: string[] = [];
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT", componentPropertyDefinitions: { "Show#1:0": { type: "BOOLEAN" } }, deleteComponentProperty: (n: string) => calls.push(n) };
    const res = await handle(req("delete_component_property", ["1:1"], { propertyName: "Show#1:0" }));
    expect(calls).toEqual(["Show#1:0"]);
    expect(res?.data.deleted).toBe("Show#1:0");
  });
});

describe("set_component_property_references", () => {
  it("merges references and removes null keys", async () => {
    mockNodes["1:1"] = { id: "1:1", name: "T", type: "TEXT", componentPropertyReferences: { visible: "Show#1:0" } };
    const res = await handle(req("set_component_property_references", ["1:1"], { references: { characters: "Label#2:0", visible: null } }));
    expect(res?.data.references).toEqual({ characters: "Label#2:0" });
  });

  it("restricts characters to TEXT and mainComponent to INSTANCE", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "FRAME" };
    await expect(handle(req("set_component_property_references", ["1:1"], { references: { characters: "a" } }))).rejects.toThrow("TEXT");
    await expect(handle(req("set_component_property_references", ["1:1"], { references: { mainComponent: "a" } }))).rejects.toThrow("INSTANCE");
    await expect(handle(req("set_component_property_references", ["1:1"], { references: { bogus: "a" } }))).rejects.toThrow("Unsupported");
  });
});

describe("create_instance", () => {
  it("instantiates a component at a parent and position", async () => {
    mockNodes["1:1"] = makeComponent("1:1", "Btn");
    const appended: any[] = [];
    mockNodes["5:5"] = { id: "5:5", type: "FRAME", appendChild: (n: any) => appended.push(n) };
    const res = await handle(req("create_instance", [], { componentId: "1:1", parentId: "5:5", x: 10, y: 20, name: "Inst" }));
    expect(appended.length).toBe(1);
    expect(appended[0].x).toBe(10);
    expect(res?.data.name).toBe("Inst");
    expect(res?.data.mainComponentId).toBe("1:1");
  });

  it("picks the variant matching variantProperties from a set", async () => {
    const a = makeComponent("1:1", "Size=S", { Size: "S" });
    const b = makeComponent("1:2", "Size=L", { Size: "L" });
    mockNodes["9:9"] = { id: "9:9", name: "Set", type: "COMPONENT_SET", children: [a, b], defaultVariant: a };
    const res = await handle(req("create_instance", [], { componentId: "9:9", variantProperties: { Size: "L" } }));
    expect(res?.data.mainComponentId).toBe("1:2");
  });

  it("uses defaultVariant when no variantProperties", async () => {
    const a = makeComponent("1:1", "Size=S", { Size: "S" });
    mockNodes["9:9"] = { id: "9:9", name: "Set", type: "COMPONENT_SET", children: [a], defaultVariant: a };
    const res = await handle(req("create_instance", [], { componentId: "9:9" }));
    expect(res?.data.mainComponentId).toBe("1:1");
  });

  it("lists available variants when none match", async () => {
    const a = makeComponent("1:1", "Size=S", { Size: "S" });
    mockNodes["9:9"] = { id: "9:9", name: "Set", type: "COMPONENT_SET", children: [a], defaultVariant: a };
    await expect(handle(req("create_instance", [], { componentId: "9:9", variantProperties: { Size: "XL" } }))).rejects.toThrow("Available variants: Size=S");
  });
});

describe("set_instance_properties", () => {
  it("maps short names to full names and calls setProperties", async () => {
    const calls: any[] = [];
    mockNodes["1:1"] = {
      id: "1:1", type: "INSTANCE",
      componentProperties: { "Label#1:0": { type: "TEXT", value: "a" }, Size: { type: "VARIANT", value: "S" } },
      setProperties: (m: any) => calls.push(m),
    };
    const res = await handle(req("set_instance_properties", ["1:1"], { properties: { Label: "Hello", Size: "L" } }));
    expect(calls[0]).toEqual({ "Label#1:0": "Hello", Size: "L" });
    expect(res?.data.results[0].componentProperties).toBeDefined();
  });

  it("reports per-node errors", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "FRAME" };
    const res = await handle(req("set_instance_properties", ["1:1", "8:8"], { properties: { a: 1 } }));
    expect(res?.data.results[0].error).toContain("not an INSTANCE");
    expect(res?.data.results[1].error).toContain("not found");
  });
});

describe("set_component_description", () => {
  it("sets description and markdown", async () => {
    mockNodes["1:1"] = { id: "1:1", name: "C", type: "COMPONENT_SET" };
    const res = await handle(req("set_component_description", ["1:1"], { description: "d" }));
    expect(res?.data.description).toBe("d");
    const res2 = await handle(req("set_component_description", ["1:1"], { descriptionMarkdown: "**d**" }));
    expect(res2?.data.descriptionMarkdown).toBe("**d**");
  });

  it("requires a value and a component", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT" };
    await expect(handle(req("set_component_description", ["1:1"], {}))).rejects.toThrow("required");
    mockNodes["1:2"] = { id: "1:2", type: "FRAME" };
    await expect(handle(req("set_component_description", ["1:2"], { description: "x" }))).rejects.toThrow("not a COMPONENT");
  });
});

describe("get_component_properties", () => {
  it("returns definitions and variants for a set", async () => {
    const a = makeComponent("1:1", "Size=S", { Size: "S" });
    mockNodes["9:9"] = { id: "9:9", name: "Set", type: "COMPONENT_SET", children: [a], componentPropertyDefinitions: { Size: {} } };
    const res = await handle(req("get_component_properties", ["9:9"]));
    expect(res?.data.componentPropertyDefinitions).toEqual({ Size: {} });
    expect(res?.data.variants[0].variantProperties).toEqual({ Size: "S" });
  });

  it("returns componentProperties for an instance", async () => {
    mockNodes["1:1"] = { id: "1:1", name: "I", type: "INSTANCE", componentProperties: { a: 1 }, getMainComponentAsync: async () => ({ id: "2:2" }) };
    const res = await handle(req("get_component_properties", ["1:1"]));
    expect(res?.data.componentProperties).toEqual({ a: 1 });
    expect(res?.data.mainComponentId).toBe("2:2");
  });
});

describe("review follow-ups", () => {
  it("partial variant match prefers the one closest to the default", async () => {
    const mk = (id: string, vp: any) => makeComponent(id, JSON.stringify(vp), vp);
    const a = mk("1:1", { Size: "S", State: "Default" });
    const b = mk("1:2", { Size: "L", State: "Hover" });
    const c = mk("1:3", { Size: "L", State: "Default" });
    mockNodes["9:9"] = { id: "9:9", name: "Set", type: "COMPONENT_SET", children: [a, b, c], defaultVariant: a };
    const res = await handle(req("create_instance", [], { componentId: "9:9", variantProperties: { Size: "L" } }));
    expect(res?.data.mainComponentId).toBe("1:3");
  });

  it("variantProperties on a variant child resolves in its parent set; plain component throws", async () => {
    const a = makeComponent("1:1", "a", { Size: "S" });
    const b = makeComponent("1:2", "b", { Size: "L" });
    const set: any = { id: "9:9", name: "Set", type: "COMPONENT_SET", children: [a, b], defaultVariant: a };
    a.parent = set; b.parent = set;
    mockNodes["1:1"] = a;
    const res = await handle(req("create_instance", [], { componentId: "1:1", variantProperties: { Size: "L" } }));
    expect(res?.data.mainComponentId).toBe("1:2");
    mockNodes["2:2"] = makeComponent("2:2", "x");
    await expect(handle(req("create_instance", [], { componentId: "2:2", variantProperties: { Size: "L" } }))).rejects.toThrow("only applies to a COMPONENT_SET");
  });

  it("ignores caller type when preferredValues key is a node id", async () => {
    const calls: any[] = [];
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT", addComponentProperty: (...a: any[]) => { calls.push(a); return "I#1:0"; } };
    mockNodes["2:2"] = makeComponent("2:2", "Icon");
    mockNodes["2:3"] = makeComponent("2:3", "D");
    await handle(req("add_component_property", ["1:1"], { name: "I", type: "INSTANCE_SWAP", defaultValue: "2:3", preferredValues: [{ type: "COMPONENT_SET", key: "2:2" }] }));
    expect(calls[0][3].preferredValues[0].type).toBe("COMPONENT");
  });

  it("validates preferredValues and INSTANCE_SWAP default", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT", addComponentProperty: () => "x" };
    mockNodes["3:3"] = { id: "3:3", type: "FRAME" };
    mockNodes["2:3"] = makeComponent("2:3", "D");
    await expect(handle(req("add_component_property", ["1:1"], { name: "I", type: "INSTANCE_SWAP", defaultValue: "3:3" }))).rejects.toThrow("not a COMPONENT");
    const add = (pv: any) => handle(req("add_component_property", ["1:1"], { name: "I", type: "INSTANCE_SWAP", defaultValue: "2:3", preferredValues: pv }));
    await expect(add("nope")).rejects.toThrow("must be an array");
    await expect(add([{ type: "COMPONENT" }])).rejects.toThrow("needs a key");
    await expect(add([{ key: "abc" }])).rejects.toThrow("type must be");
    await expect(add([{ key: "3:3" }])).rejects.toThrow("not a COMPONENT or COMPONENT_SET");
    await expect(add([{ key: "8:8" }])).rejects.toThrow("not found");
  });

  it("rejects property edits on variant children and bad definitions", async () => {
    const child: any = { id: "1:2", type: "COMPONENT", parent: { id: "9:9", type: "COMPONENT_SET" } };
    mockNodes["1:2"] = child;
    await expect(handle(req("add_component_property", ["1:2"], { name: "a", type: "TEXT", defaultValue: "x" }))).rejects.toThrow("parent COMPONENT_SET 9:9");
    await expect(handle(req("delete_component_property", ["1:2"], { propertyName: "a" }))).rejects.toThrow("parent COMPONENT_SET 9:9");
    mockNodes["1:1"] = { id: "1:1", type: "COMPONENT_SET", componentPropertyDefinitions: { Size: { type: "VARIANT" }, "T#1:0": { type: "TEXT" } }, editComponentProperty: () => "x", deleteComponentProperty: () => {} };
    await expect(handle(req("edit_component_property", ["1:1"], { propertyName: "Size", defaultValue: "S" }))).rejects.toThrow("not supported");
    await expect(handle(req("edit_component_property", ["1:1"], { propertyName: "T#1:0", preferredValues: [] }))).rejects.toThrow("INSTANCE_SWAP");
    await expect(handle(req("delete_component_property", ["1:1"], { propertyName: "Nope" }))).rejects.toThrow("Available: Size, T#1:0");
  });

  it("reports ambiguous bare property names", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "INSTANCE", componentProperties: { "L#1:0": {}, "L#2:0": {} }, setProperties: () => {} };
    const res = await handle(req("set_instance_properties", ["1:1"], { properties: { L: "x" } }));
    expect(res?.data.results[0].error).toContain("ambiguous");
  });

  it("combine_as_variants uses an explicit parentId", async () => {
    mockNodes["1:1"] = makeComponent("1:1", "A");
    mockNodes["5:5"] = { id: "5:5", type: "FRAME", appendChild: () => {} };
    await handle(req("combine_as_variants", ["1:1"], { parentId: "5:5" }));
    expect(combined.parent.id).toBe("5:5");
  });

  it("description markdown takes precedence", async () => {
    const n: any = { id: "1:1", name: "C", type: "COMPONENT", description: "old" };
    mockNodes["1:1"] = n;
    await handle(req("set_component_description", ["1:1"], { description: "plain", descriptionMarkdown: "**m**" }));
    expect(n.description).toBe("old");
    expect(n.descriptionMarkdown).toBe("**m**");
  });
});

describe("edit defaultValue type checks and undo on failure", () => {
  it("edit_component_property checks defaultValue against the property type", async () => {
    mockNodes["1:1"] = {
      id: "1:1", type: "COMPONENT",
      componentPropertyDefinitions: { "Show#1:0": { type: "BOOLEAN" }, "T#2:0": { type: "TEXT" }, "Icon#3:0": { type: "INSTANCE_SWAP" } },
      editComponentProperty: () => "x",
    };
    mockNodes["5:5"] = { id: "5:5", type: "FRAME" };
    await expect(handle(req("edit_component_property", ["1:1"], { propertyName: "Show#1:0", defaultValue: "yes" }))).rejects.toThrow("must be a boolean");
    await expect(handle(req("edit_component_property", ["1:1"], { propertyName: "T#2:0", defaultValue: true }))).rejects.toThrow("must be a string");
    await expect(handle(req("edit_component_property", ["1:1"], { propertyName: "Icon#3:0", defaultValue: "5:5" }))).rejects.toThrow("is not a COMPONENT");
    const res = await handle(req("edit_component_property", ["1:1"], { propertyName: "Show#1:0", defaultValue: false }));
    expect(res?.data.propertyName).toBe("x");
  });

  it("set_instance_properties skips commitUndo when every node fails", async () => {
    mockNodes["1:1"] = { id: "1:1", type: "FRAME" };
    const res = await handle(req("set_instance_properties", ["1:1", "9:99"], { properties: { a: "x" } }));
    expect(res?.data.results.every((r: any) => r.error)).toBe(true);
    expect(commitUndoCalled).toBe(false);
  });
});
