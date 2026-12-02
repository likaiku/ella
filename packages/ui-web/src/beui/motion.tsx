import type { HTMLMotionProps, SVGMotionProps } from "motion/react";
import {
  AnimatePresence,
  animate,
  motion,
  useInView,
  useMotionValue,
  useReducedMotion,
  useReducedMotionConfig,
  useSpring,
} from "motion/react";
import type { ComponentPropsWithRef, ReactElement, ReactNode, Ref, RefAttributes } from "react";
import { createElement, useSyncExternalStore } from "react";

type BeuiTag = keyof HTMLElementTagNameMap | keyof SVGElementTagNameMap;
type ElementForTag<Tag extends BeuiTag> = Tag extends keyof HTMLElementTagNameMap
  ? HTMLElementTagNameMap[Tag]
  : Tag extends keyof SVGElementTagNameMap
    ? SVGElementTagNameMap[Tag]
    : never;
type IntrinsicMotionProps<Tag extends BeuiTag> = Tag extends keyof HTMLElementTagNameMap
  ? HTMLMotionProps<Tag>
  : SVGMotionProps<ElementForTag<Tag>>;

type DomEventNames =
  | "onAnimationStart"
  | "onAnimationEnd"
  | "onAnimationIteration"
  | "onDrag"
  | "onDragStart"
  | "onDragEnd";
type DomEventHandlers<Tag extends BeuiTag> = Pick<ComponentPropsWithRef<Tag>, DomEventNames>;

/** Motion owns animation, while React's colliding DOM event names keep their native meaning. */
export type BeuiMotionProps<Tag extends BeuiTag> = Omit<
  IntrinsicMotionProps<Tag>,
  keyof DomEventHandlers<Tag>
> &
  DomEventHandlers<Tag>;

type DomEventContainer = { [Name in DomEventNames]?: unknown };
type AnyBeuiMotionProps = { [Tag in BeuiTag]: BeuiMotionProps<Tag> }[BeuiTag];
type NativeProps = Omit<AnyBeuiMotionProps, DomEventNames | "children"> & {
  children?: ReactNode;
  domEventHandlers: DomEventContainer;
  ref?: Ref<Element>;
};
type BeuiMotionComponent<ElementType extends Element, Props> = (
  props: Props & RefAttributes<ElementType>,
) => ReactElement;

function createNative(tag: BeuiTag, type: "html" | "svg") {
  // biome-ignore lint/correctness/noComponentHookFactories: This per-tag component is created once so the intrinsic element cannot become a Motion prop.
  function Native({ domEventHandlers, ...props }: NativeProps) {
    return createElement(tag, { ...props, ...domEventHandlers });
  }

  return motion.create<NativeProps, string>(Native, { type });
}

type CreatedMotionComponent = ReturnType<typeof createNative>;

function BeuiMotion({
  motionComponent: MotionComponent,
  onAnimationStart,
  onAnimationEnd,
  onAnimationIteration,
  onDrag,
  onDragStart,
  onDragEnd,
  ...props
}: AnyBeuiMotionProps & RefAttributes<Element> & { motionComponent: CreatedMotionComponent }) {
  const { ref } = props;
  return (
    <MotionComponent
      {...props}
      ref={ref}
      domEventHandlers={{
        onAnimationStart,
        onAnimationEnd,
        onAnimationIteration,
        onDrag,
        onDragStart,
        onDragEnd,
      }}
    />
  );
}

function createMotionAdapter<ElementType extends Element>(
  tag: BeuiTag,
  type: "html" | "svg",
): BeuiMotionComponent<ElementType, AnyBeuiMotionProps> {
  // Keep the intrinsic tag in the closure, never in a prop Motion can consume or filter.
  const MotionComponent = createNative(tag, type);
  return (props) => createElement(BeuiMotion, { ...props, motionComponent: MotionComponent });
}

export function createBeuiMotion<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
): BeuiMotionComponent<HTMLElementTagNameMap[Tag], BeuiMotionProps<Tag>>;
export function createBeuiMotion<Tag extends keyof SVGElementTagNameMap>(
  tag: Tag,
): BeuiMotionComponent<SVGElementTagNameMap[Tag], BeuiMotionProps<Tag>>;
export function createBeuiMotion(tag: BeuiTag): unknown {
  return tag === "svg"
    ? createMotionAdapter<SVGSVGElement>(tag, "svg")
    : createMotionAdapter<HTMLElement>(tag, "html");
}

export const beuiMotion = {
  a: createBeuiMotion("a"),
  button: createBeuiMotion("button"),
  circle: createBeuiMotion("circle"),
  div: createBeuiMotion("div"),
  g: createBeuiMotion("g"),
  path: createBeuiMotion("path"),
  rect: createBeuiMotion("rect"),
  span: createBeuiMotion("span"),
  svg: createBeuiMotion("svg"),
};

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  const media = window.matchMedia?.(REDUCED_MOTION_QUERY);
  if (!media?.addEventListener) return () => {};
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function reducedMotionSnapshot() {
  return window.matchMedia?.(REDUCED_MOTION_QUERY).matches ?? false;
}

export function useBeuiReducedMotion() {
  const configured = useReducedMotionConfig();
  const system = useSyncExternalStore(subscribeReducedMotion, reducedMotionSnapshot, () => false);
  return configured || system;
}

export async function beuiStartViewTransition(update: () => void | Promise<void>) {
  if (
    typeof document.startViewTransition !== "function" ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    await update();
    return;
  }
  return document.startViewTransition(update);
}

export {
  AnimatePresence,
  animate as beuiAnimate,
  useInView,
  useMotionValue,
  useReducedMotion,
  useReducedMotionConfig,
  useSpring,
};
