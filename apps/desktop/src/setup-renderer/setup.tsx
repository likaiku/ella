import { mountSetupView } from "./setup-view.js";

// The controller translates and binds the same DOM the shared components rendered.
mountSetupView();
await import("./setup-controller.js");
