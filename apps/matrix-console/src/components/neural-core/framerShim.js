/* Minimal stand-in for the Framer runtime, used by the vendored NeuralBrain
   component. Outside the Framer canvas there is no property panel, so
   addPropertyControls is a no-op and useIsStaticRenderer is always false: the
   canvas renders and animates live. The control definitions themselves stay in
   NeuralBrainCore.js untouched, and every default lives in getResolvedProps(),
   so nothing depends on this shim for behaviour. */

export const ControlType = {
  Number: "number",
  Boolean: "boolean",
  Color: "color",
  String: "string",
  Enum: "enum",
  Image: "image",
  Array: "array",
  Object: "object",
  File: "file",
  ComponentInstance: "componentinstance",
  EventHandler: "eventhandler",
  Transition: "transition",
  Date: "date",
  Link: "link",
};

// The Framer canvas uses this to declare a component's editable props.
// There is no canvas here, so the declarations are intentionally discarded.
export function addPropertyControls() {}

// Framer's static (SSR/export) render pass. This app renders live, so the
// animated path is always taken. Returning a constant keeps it referentially
// stable across renders.
export function useIsStaticRenderer() {
  return false;
}
