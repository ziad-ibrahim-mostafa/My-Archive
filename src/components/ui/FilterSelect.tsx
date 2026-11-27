'use client';

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

export interface FilterSelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

interface FilterSelectProps<T extends string = string> {
  id: string;
  labelId: string;
  value: T;
  options: FilterSelectOption<T>[];
  onChange: (value: T) => void;
  triggerClassName?: string;
}

/**
 * Accessible select-only combobox/listbox popover styled with the archive design tokens.
 * Supports mouse/touch, ArrowUp/ArrowDown/Home/End, Enter/Space, Escape, Tab, and typeahead.
 */
export function FilterSelect<T extends string = string>({
  id,
  labelId,
  value,
  options,
  onChange,
  triggerClassName = '',
}: FilterSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [keyboardNav, setKeyboardNav] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [alignEnd, setAlignEnd] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listboxRef = useRef<HTMLUListElement | null>(null);
  const ignoreNextClickRef = useRef(false);
  const typeaheadRef = useRef<{ buffer: string; timer: number | null }>({
    buffer: '',
    timer: null,
  });

  const listboxId = useId();
  const valueId = useId();

  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : options[0];

  function findNextEnabledIndex(start: number, step: 1 | -1): number {
    if (options.length === 0) return -1;
    let idx = start;
    for (let i = 0; i < options.length; i++) {
      idx = (idx + step + options.length) % options.length;
      if (!options[idx]?.disabled) return idx;
    }
    return -1;
  }

  function findEdgeEnabledIndex(fromStart: boolean): number {
    const indices = fromStart
      ? options.map((_, i) => i)
      : options.map((_, i) => options.length - 1 - i);
    for (const i of indices) {
      if (!options[i]?.disabled) return i;
    }
    return -1;
  }

  function openMenu(initialIndex?: number, viaKeyboard = false) {
    const fallbackIdx =
      selectedIndex >= 0 && !options[selectedIndex]?.disabled
        ? selectedIndex
        : findEdgeEnabledIndex(true);
    setActiveIndex(initialIndex !== undefined ? initialIndex : fallbackIdx);
    setKeyboardNav(viaKeyboard);
    setOpen(true);
  }

  function closeMenu(restoreFocus = false) {
    setOpen(false);
    setKeyboardNav(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }

  function commitSelection(opt: FilterSelectOption<T>) {
    if (opt.disabled) return;
    onChange(opt.value);
    closeMenu(true);
  }

  // Position menu intelligently to avoid viewport clipping vertically and horizontally
  useLayoutEffect(() => {
    if (!open) return;

    function updatePosition() {
      const trigger = triggerRef.current;
      const menu = listboxRef.current;
      if (!trigger) return;

      const rect = trigger.getBoundingClientRect();
      const estimatedHeight = menu
        ? menu.offsetHeight
        : Math.min(options.length * 42 + 12, 280);
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;

      setOpenUpward(spaceBelow < estimatedHeight && spaceAbove > spaceBelow);

      if (menu) {
        const menuWidth = menu.offsetWidth;
        const isRtl = getComputedStyle(trigger).direction === 'rtl';
        if (isRtl) {
          setAlignEnd(
            rect.right - menuWidth < 8 &&
              rect.left + menuWidth <= window.innerWidth - 8
          );
        } else {
          setAlignEnd(
            rect.left + menuWidth > window.innerWidth - 8 &&
              rect.right - menuWidth >= 8
          );
        }
      }
    }

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, options.length]);

  // Keep active option visible inside scrollable menu
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const optEl = listboxRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${activeIndex}"]`
    );
    optEl?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  // Close on outside pointer interaction
  useEffect(() => {
    if (!open) return;
    function handleOutside(e: PointerEvent) {
      if (!containerRef.current?.contains(e.target as Node)) {
        closeMenu(false);
      }
    }
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, [open]);

  function handleTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault();
        if (!open) {
          openMenu(undefined, true);
        } else {
          setKeyboardNav(true);
          setActiveIndex((prev) =>
            prev < 0 ? findEdgeEnabledIndex(true) : findNextEnabledIndex(prev, 1)
          );
        }
        break;
      }
      case 'ArrowUp': {
        e.preventDefault();
        if (!open) {
          openMenu(undefined, true);
        } else {
          setKeyboardNav(true);
          setActiveIndex((prev) =>
            prev < 0 ? findEdgeEnabledIndex(false) : findNextEnabledIndex(prev, -1)
          );
        }
        break;
      }
      case 'Home': {
        if (open) {
          e.preventDefault();
          setKeyboardNav(true);
          setActiveIndex(findEdgeEnabledIndex(true));
        }
        break;
      }
      case 'End': {
        if (open) {
          e.preventDefault();
          setKeyboardNav(true);
          setActiveIndex(findEdgeEnabledIndex(false));
        }
        break;
      }
      case 'Enter':
      case ' ': {
        e.preventDefault();
        e.stopPropagation();
        ignoreNextClickRef.current = true;
        window.setTimeout(() => {
          ignoreNextClickRef.current = false;
        }, 300);
        if (!open) {
          openMenu(undefined, true);
        } else if (activeIndex >= 0 && options[activeIndex]) {
          commitSelection(options[activeIndex]);
        } else {
          closeMenu(false);
        }
        break;
      }
      case 'Escape': {
        if (open) {
          e.preventDefault();
          closeMenu(true);
        }
        break;
      }
      case 'Tab': {
        if (open) {
          closeMenu(false);
        }
        break;
      }
      default: {
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const state = typeaheadRef.current;
          state.buffer += e.key.toLowerCase();
          if (state.timer !== null) window.clearTimeout(state.timer);
          state.timer = window.setTimeout(() => {
            state.buffer = '';
          }, 500);

          const startFrom = open ? (activeIndex + 1) % options.length : 0;
          const ordered = [
            ...options.slice(startFrom),
            ...options.slice(0, startFrom),
          ];
          const match = ordered.find(
            (o) => !o.disabled && o.label.toLowerCase().startsWith(state.buffer)
          );
          if (match) {
            const idx = options.indexOf(match);
            if (!open) {
              openMenu(idx, true);
            } else {
              setKeyboardNav(true);
              setActiveIndex(idx);
            }
          }
        }
        break;
      }
    }
  }

  const activeDescendantId =
    open && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined;

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-labelledby={`${labelId} ${valueId}`}
        aria-activedescendant={activeDescendantId}
        onClick={() => {
          if (ignoreNextClickRef.current) {
            ignoreNextClickRef.current = false;
            return;
          }
          if (open) {
            closeMenu(false);
          } else {
            openMenu(undefined, false);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
        onKeyUp={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            window.setTimeout(() => {
              ignoreNextClickRef.current = false;
            }, 0);
          }
        }}
        className={`${triggerClassName} flex items-center justify-between gap-2 text-start cursor-pointer ${
          open
            ? '!bg-[var(--bg)] !border-[var(--accent)] ring-2 ring-[var(--accent)]/20'
            : ''
        }`}
      >
        <span id={valueId} className="truncate">
          {selectedOption?.label ?? ''}
        </span>
        <svg
          aria-hidden="true"
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
            open ? 'rotate-180 text-[var(--accent)]' : ''
          }`}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <ul
          ref={listboxRef}
          id={listboxId}
          role="listbox"
          aria-labelledby={labelId}
          tabIndex={-1}
          style={{ boxShadow: 'var(--popover-shadow)' }}
          className={`absolute z-30 min-w-full w-max max-w-[min(22rem,calc(100vw-2rem))] max-h-72 overflow-y-auto p-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--bg)] space-y-0.5 focus:outline-none ${
            openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          } ${alignEnd ? 'end-0' : 'start-0'}`}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isActive = idx === activeIndex;

            return (
              <li
                key={opt.value || '__empty'}
                id={`${listboxId}-opt-${idx}`}
                role="option"
                data-option-index={idx}
                aria-selected={isSelected}
                aria-disabled={opt.disabled || undefined}
                onMouseEnter={() => {
                  if (!opt.disabled) {
                    setKeyboardNav(false);
                    setActiveIndex(idx);
                  }
                }}
                onMouseDown={(e) => {
                  // Prevent trigger blur before click fires
                  e.preventDefault();
                }}
                onClick={() => commitSelection(opt)}
                className={`min-h-[40px] px-3 py-2 rounded-[6px] text-sm flex items-center justify-between gap-3 select-none transition-colors duration-150 ${
                  opt.disabled
                    ? 'opacity-45 cursor-not-allowed text-[var(--text-muted)]'
                    : isSelected
                      ? `cursor-pointer bg-[var(--accent)]/12 text-[var(--accent)] font-medium ${
                          isActive && keyboardNav
                            ? 'ring-2 ring-inset ring-[var(--accent)]/50'
                            : isActive
                              ? 'bg-[var(--accent)]/16'
                              : ''
                        }`
                      : isActive
                        ? `cursor-pointer bg-[var(--surface-hover)] text-[var(--text)] ${
                            keyboardNav
                              ? 'ring-2 ring-inset ring-[var(--accent)]/45'
                              : ''
                          }`
                        : 'cursor-pointer text-[var(--text)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                <span className="truncate">{opt.label}</span>
                {isSelected && (
                  <svg
                    aria-hidden="true"
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="shrink-0 text-[var(--accent)]"
                  >
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
