// Component-library writes: variants, component properties, instances, descriptions.

import { getParentNode } from "./write-helpers";

const PROPERTY_TYPES = ["BOOLEAN", "TEXT", "INSTANCE_SWAP", "VARIANT"];
const NODE_ID_RE = /^I?\d+:\d+(;\d+:\d+)*$/;

const getNode = async (id: string): Promise<any> => {
  const node = await figma.getNodeByIdAsync(id);
  if (!node) throw new Error(`Node not found: ${id}`);
  return node;
};

const getComponentOrSet = async (id: string | undefined): Promise<any> => {
  if (!id) throw new Error("nodeId is required");
  const node = await getNode(id);
  if (node.type !== "COMPONENT" && node.type !== "COMPONENT_SET") {
    throw new Error(`Node ${id} is not a COMPONENT or COMPONENT_SET (got ${node.type})`);
  }
  return node;
};

// Accepts {type, key} entries; `key` may also be a node id of a component/set, which is resolved to its key.
const resolvePreferredValues = async (values: any): Promise<{ type: string; key: string }[]> => {
  if (!Array.isArray(values)) throw new Error("preferredValues must be an array");
  const out: { type: string; key: string }[] = [];
  for (const v of values) {
    if (!v || typeof v.key !== "string" || !v.key) {
      throw new Error("each preferredValues entry needs a key (component key or node id)");
    }
    let type = v.type;
    let key = v.key;
    if (NODE_ID_RE.test(key)) {
      const n = (await figma.getNodeByIdAsync(key)) as any;
      if (!n) throw new Error(`preferredValues node not found: ${key}`);
      if (n.type !== "COMPONENT" && n.type !== "COMPONENT_SET") {
        throw new Error(`preferredValues node ${key} is not a COMPONENT or COMPONENT_SET`);
      }
      key = n.key;
      type = n.type;
    }
    if (type !== "COMPONENT" && type !== "COMPONENT_SET") {
      throw new Error(`preferredValues type must be COMPONENT or COMPONENT_SET, got: ${type}`);
    }
    out.push({ type, key });
  }
  return out;
};

// Variant children cannot own properties; the parent set does.
const ensureNotVariantChild = (node: any, verb: string) => {
  if (node.type === "COMPONENT" && node.parent && node.parent.type === "COMPONENT_SET") {
    throw new Error(`${verb} the property on the parent COMPONENT_SET ${node.parent.id}`);
  }
};

const getDefinition = (node: any, propertyName: string) => {
  const defs = node.componentPropertyDefinitions || {};
  const def = defs[propertyName];
  if (!def) {
    throw new Error(`Property not found: ${propertyName}. Available: ${Object.keys(defs).join(", ") || "(none)"}`);
  }
  return def;
};

const variantsOf = (set: any) =>
  (set.children || [])
    .filter((c: any) => c.type === "COMPONENT")
    .map((c: any) => ({ id: c.id, name: c.name, variantProperties: c.variantProperties ?? null }));

export const handleWriteComponentPropsRequest = async (request: any) => {
  const respond = (data: any) => ({ type: request.type, requestId: request.requestId, data });
  const p = request.params || {};

  switch (request.type) {
    case "combine_as_variants": {
      const ids: string[] = request.nodeIds || [];
      if (ids.length === 0) throw new Error("nodeIds is required");
      const components: any[] = [];
      for (const id of ids) {
        const n = await getNode(id);
        if (n.type !== "COMPONENT") throw new Error(`Node ${id} is not a COMPONENT (got ${n.type})`);
        components.push(n);
      }
      const parent: any = p.parentId ? await getParentNode(p.parentId) : components[0].parent;
      if (!parent) throw new Error("Components must have a parent");
      const set = figma.combineAsVariants(components, parent);
      if (p.name) set.name = p.name;
      figma.commitUndo();
      return respond({ id: set.id, name: set.name, type: set.type, variants: variantsOf(set) });
    }

    case "add_component_property": {
      const node = await getComponentOrSet(request.nodeIds && request.nodeIds[0]);
      ensureNotVariantChild(node, "Add");
      if (!p.name) throw new Error("name is required");
      if (!PROPERTY_TYPES.includes(p.type)) {
        throw new Error(`type must be one of ${PROPERTY_TYPES.join(", ")}, got: ${p.type}`);
      }
      if (p.type === "VARIANT" && node.type !== "COMPONENT_SET") {
        throw new Error("VARIANT properties can only be added to a COMPONENT_SET");
      }
      if (p.defaultValue === undefined || p.defaultValue === null) throw new Error("defaultValue is required");
      let defaultValue = p.defaultValue;
      if (p.type === "BOOLEAN" && typeof defaultValue !== "boolean") throw new Error("defaultValue must be a boolean for BOOLEAN");
      if (p.type !== "BOOLEAN" && typeof defaultValue !== "string") throw new Error(`defaultValue must be a string for ${p.type}`);
      if (p.type === "INSTANCE_SWAP") {
        const target = await getNode(defaultValue);
        if (target.type !== "COMPONENT") throw new Error(`INSTANCE_SWAP defaultValue ${defaultValue} is not a COMPONENT`);
      }
      const options: any = {};
      if (p.preferredValues !== undefined) options.preferredValues = await resolvePreferredValues(p.preferredValues);
      const propertyName =
        Object.keys(options).length > 0
          ? node.addComponentProperty(p.name, p.type, defaultValue, options)
          : node.addComponentProperty(p.name, p.type, defaultValue);
      figma.commitUndo();
      return respond({
        id: node.id,
        propertyName,
        componentPropertyDefinitions: node.componentPropertyDefinitions,
      });
    }

    case "edit_component_property": {
      const node = await getComponentOrSet(request.nodeIds && request.nodeIds[0]);
      if (!p.propertyName) throw new Error("propertyName is required");
      ensureNotVariantChild(node, "Edit");
      const def = getDefinition(node, p.propertyName);
      if (p.defaultValue !== undefined && def.type === "VARIANT") {
        throw new Error("Editing the defaultValue of a VARIANT property is not supported");
      }
      if (p.preferredValues !== undefined && def.type !== "INSTANCE_SWAP") {
        throw new Error(`preferredValues only applies to INSTANCE_SWAP properties (got ${def.type})`);
      }
      if (p.defaultValue !== undefined) {
        if (def.type === "BOOLEAN" && typeof p.defaultValue !== "boolean") {
          throw new Error("defaultValue must be a boolean for BOOLEAN");
        }
        if (def.type !== "BOOLEAN" && typeof p.defaultValue !== "string") {
          throw new Error(`defaultValue must be a string for ${def.type}`);
        }
        if (def.type === "INSTANCE_SWAP") {
          const target = await getNode(p.defaultValue);
          if (target.type !== "COMPONENT") throw new Error(`INSTANCE_SWAP defaultValue ${p.defaultValue} is not a COMPONENT`);
        }
      }
      const newProps: any = {};
      if (p.name !== undefined) newProps.name = p.name;
      if (p.defaultValue !== undefined) newProps.defaultValue = p.defaultValue;
      if (p.preferredValues !== undefined) newProps.preferredValues = await resolvePreferredValues(p.preferredValues);
      if (Object.keys(newProps).length === 0) throw new Error("provide at least one of name, defaultValue, preferredValues");
      const newName = node.editComponentProperty(p.propertyName, newProps);
      figma.commitUndo();
      return respond({
        id: node.id,
        propertyName: newName,
        componentPropertyDefinitions: node.componentPropertyDefinitions,
      });
    }

    case "delete_component_property": {
      const node = await getComponentOrSet(request.nodeIds && request.nodeIds[0]);
      if (!p.propertyName) throw new Error("propertyName is required");
      ensureNotVariantChild(node, "Delete");
      getDefinition(node, p.propertyName);
      node.deleteComponentProperty(p.propertyName);
      figma.commitUndo();
      return respond({
        id: node.id,
        deleted: p.propertyName,
        componentPropertyDefinitions: node.componentPropertyDefinitions,
      });
    }

    case "set_component_property_references": {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) throw new Error("nodeId is required");
      const node = await getNode(nodeId);
      const refs = p.references;
      if (!refs || typeof refs !== "object" || Array.isArray(refs)) throw new Error("references must be an object");
      const allowed = ["visible", "characters", "mainComponent"];
      const merged: Record<string, string> = { ...(node.componentPropertyReferences || {}) };
      for (const key of Object.keys(refs)) {
        if (!allowed.includes(key)) throw new Error(`Unsupported reference key: ${key} (use visible, characters, mainComponent)`);
        const value = refs[key];
        if (value === null) { delete merged[key]; continue; }
        if (typeof value !== "string" || !value) throw new Error(`references.${key} must be a property name string or null`);
        if (key === "characters" && node.type !== "TEXT") throw new Error(`characters can only be bound on TEXT nodes (got ${node.type})`);
        if (key === "mainComponent" && node.type !== "INSTANCE") throw new Error(`mainComponent can only be bound on INSTANCE nodes (got ${node.type})`);
        merged[key] = value;
      }
      node.componentPropertyReferences = merged;
      figma.commitUndo();
      return respond({ id: node.id, name: node.name, references: node.componentPropertyReferences });
    }

    case "create_instance": {
      if (!p.componentId) throw new Error("componentId is required");
      let source = await getComponentOrSet(p.componentId);
      const wanted = p.variantProperties;
      const hasWanted = wanted && Object.keys(wanted).length > 0;
      if (hasWanted && source.type === "COMPONENT") {
        if (source.parent && source.parent.type === "COMPONENT_SET") source = source.parent;
        else throw new Error("variantProperties only applies to a COMPONENT_SET");
      }
      let component: any = source;
      if (source.type === "COMPONENT_SET") {
        const variants = (source.children || []).filter((c: any) => c.type === "COMPONENT");
        if (hasWanted) {
          const matches = variants.filter((c: any) =>
            Object.keys(wanted).every((k) => (c.variantProperties || {})[k] === wanted[k])
          );
          if (matches.length === 0) {
            const available = variants.map((c: any) => c.name).join("; ");
            throw new Error(`No variant of ${source.name} matches ${JSON.stringify(wanted)}. Available variants: ${available}`);
          }
          // Partial selection: prefer the match closest to the default variant.
          const def = (source.defaultVariant && source.defaultVariant.variantProperties) || {};
          const score = (c: any) =>
            Object.keys(def).filter((k) => (c.variantProperties || {})[k] === def[k]).length;
          component = matches.reduce((best: any, c: any) => (score(c) > score(best) ? c : best), matches[0]);
        } else {
          component = source.defaultVariant;
          if (!component) throw new Error(`Component set ${p.componentId} has no default variant`);
        }
      }
      const instance = component.createInstance();
      if (p.parentId) {
        const parent: any = await getParentNode(p.parentId);
        parent.appendChild(instance);
      }
      if (p.x != null) instance.x = p.x;
      if (p.y != null) instance.y = p.y;
      if (p.name) instance.name = p.name;
      figma.commitUndo();
      return respond({
        id: instance.id,
        name: instance.name,
        type: instance.type,
        mainComponentId: component.id,
        mainComponentName: component.name,
      });
    }

    case "set_instance_properties": {
      const ids: string[] = request.nodeIds || [];
      if (ids.length === 0) throw new Error("nodeIds is required");
      const props = p.properties;
      if (!props || typeof props !== "object" || Array.isArray(props) || Object.keys(props).length === 0) {
        throw new Error("properties must be a non-empty object");
      }
      const results: any[] = [];
      let changed = 0;
      for (const id of ids) {
        const n = (await figma.getNodeByIdAsync(id)) as any;
        if (!n) { results.push({ nodeId: id, error: "Node not found" }); continue; }
        if (n.type !== "INSTANCE") { results.push({ nodeId: id, error: "Node is not an INSTANCE" }); continue; }
        try {
          const existing = Object.keys(n.componentProperties || {});
          const mapped: Record<string, any> = {};
          for (const key of Object.keys(props)) {
            if (existing.includes(key) || key.includes("#")) { mapped[key] = props[key]; continue; }
            const matches = existing.filter((e) => e.split("#")[0] === key);
            if (matches.length > 1) throw new Error(`Property name "${key}" is ambiguous: ${matches.join(", ")}`);
            mapped[matches.length === 1 ? matches[0] : key] = props[key];
          }
          n.setProperties(mapped);
          changed++;
          results.push({ nodeId: id, componentProperties: n.componentProperties });
        } catch (e) {
          results.push({ nodeId: id, error: e instanceof Error ? e.message : String(e) });
        }
      }
      if (changed > 0) figma.commitUndo();
      return respond({ results });
    }

    case "set_component_description": {
      const node = await getComponentOrSet(request.nodeIds && request.nodeIds[0]);
      if (p.description === undefined && p.descriptionMarkdown === undefined) {
        throw new Error("description or descriptionMarkdown is required");
      }
      // descriptionMarkdown also sets the plain description, so it takes precedence.
      if (p.descriptionMarkdown !== undefined) node.descriptionMarkdown = p.descriptionMarkdown;
      else node.description = p.description;
      figma.commitUndo();
      return respond({
        id: node.id,
        name: node.name,
        description: node.description,
        descriptionMarkdown: node.descriptionMarkdown,
      });
    }

    case "get_component_properties": {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) throw new Error("nodeId is required");
      const node = await getNode(nodeId);
      if (node.type === "INSTANCE") {
        const main = await node.getMainComponentAsync();
        return respond({
          id: node.id,
          name: node.name,
          type: node.type,
          componentProperties: node.componentProperties,
          mainComponentId: main ? main.id : null,
        });
      }
      if (node.type !== "COMPONENT" && node.type !== "COMPONENT_SET") {
        throw new Error(`Node ${nodeId} is not a COMPONENT, COMPONENT_SET or INSTANCE (got ${node.type})`);
      }
      const data: any = { id: node.id, name: node.name, type: node.type };
      if (node.type === "COMPONENT_SET") {
        data.componentPropertyDefinitions = node.componentPropertyDefinitions;
        data.variants = variantsOf(node);
      } else {
        // A variant inside a set has no own definitions (the set owns them).
        data.componentPropertyDefinitions =
          node.parent && node.parent.type === "COMPONENT_SET" ? null : node.componentPropertyDefinitions;
        data.variantProperties = node.variantProperties ?? null;
      }
      return respond(data);
    }

    default:
      return null;
  }
};
