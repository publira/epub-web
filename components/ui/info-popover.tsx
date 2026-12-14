"use client";

import { Info } from "lucide-react";
import { useId, useRef } from "react";
import type { ReactNode } from "react";

interface InfoPopoverProps {
  children: ReactNode;
  label: string;
}

export const InfoPopover = ({ children, label }: InfoPopoverProps) => {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);

  return (
    <div
      className="inline-flex shrink-0"
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && hovering.current) {
          popover.current?.hidePopover();
        }
      }}
    >
      <button
        aria-label={label}
        className="grid size-8 cursor-pointer place-items-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        onClick={(event) => {
          if (hovering.current && popover.current?.matches(":popover-open")) {
            // Keep a hovered popover open on the first click.
            event.preventDefault();
            hovering.current = false;
          }
        }}
        onPointerEnter={(event) => {
          const panel = popover.current;
          if (
            event.pointerType === "mouse" &&
            panel &&
            !panel.matches(":popover-open")
          ) {
            hovering.current = true;
            panel.showPopover({ source: event.currentTarget });
          }
        }}
        popoverTarget={id}
        type="button"
      >
        <Info aria-hidden="true" size={17} />
      </button>
      <div
        className="max-h-[min(24rem,75dvh)] w-max max-w-[min(21rem,calc(100dvw-2rem))] overflow-y-auto rounded-surface border border-border bg-popover p-3 text-sm leading-relaxed font-normal text-popover-foreground shadow-floating [position-area:bottom] [position-try-fallbacks:bottom_span-right,bottom_span-left,top,top_span-right,top_span-left] [position-visibility:anchors-visible] supports-[position-area:bottom]:inset-auto supports-[position-area:bottom]:mx-2 supports-[position-area:bottom]:my-0"
        id={id}
        onToggle={(event) => {
          if (event.newState === "closed") {
            hovering.current = false;
          }
        }}
        popover="auto"
        ref={popover}
      >
        {children}
      </div>
    </div>
  );
};
