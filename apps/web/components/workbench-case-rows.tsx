"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import type { TestCaseDto } from "@/lib/casepilot-api";

const groupSize = 24;

// Keep the full ordered list for filtering and keyboard navigation. Only the
// expensive row controls are windowed, in groups so Tab can cross row boundaries.
export function WorkbenchCaseRows({ cases, activeIndex, children }: {
  cases: TestCaseDto[];
  activeIndex: number;
  children: (row: TestCaseDto) => ReactNode;
}) {
  if (cases.length <= 120 || typeof IntersectionObserver === "undefined") {
    return cases.map(children);
  }
  return Array.from({ length: Math.ceil(cases.length / groupSize) }, (_, index) => {
    const start = index * groupSize;
    const end = Math.min(start + groupSize, cases.length);
    return (
      <RowGroup key={start} count={end - start} first={start === 0}
        active={activeIndex >= start && activeIndex < end}>
        {() => cases.slice(start, end).map(children)}
      </RowGroup>
    );
  });
}

function RowGroup({ count, first, active, children }: {
  count: number;
  first: boolean;
  active: boolean;
  children: () => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [visible, setVisible] = useState(first);
  const [rowHeight, setRowHeight] = useState(64);
  useEffect(() => {
    const group = ref.current!;
    const observer = new IntersectionObserver(([entry]) => {
      // Preserve the measured height of variable-length rows when scrolling away.
      if (!entry.isIntersecting && group.childElementCount && entry.boundingClientRect.height) {
        setRowHeight(entry.boundingClientRect.height / count);
      }
      setVisible(entry.isIntersecting);
    }, { root: group.closest(".principle-case-area"), rootMargin: "640px 0px" });
    observer.observe(group);
    return () => observer.disconnect();
  }, [count]);

  const mounted = visible || active || focused;
  return <div ref={ref} style={mounted ? undefined : { height: rowHeight * count }}
    onFocusCapture={() => setFocused(true)}
    onBlurCapture={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    }}>
    {mounted && children()}
  </div>;
}
