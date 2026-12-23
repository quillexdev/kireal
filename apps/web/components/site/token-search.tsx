"use client";

import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { SearchIcon } from "@/components/ui/icons";
import { getJson, type Page, paths, type TokenRef } from "@/lib/api";
import { errorText } from "@/lib/errors";
import { shortHex } from "@/lib/format";
import { useQuery } from "@/lib/query";
import { VERIFY } from "./page-link";

const PROMPT = "Paste a token address or search by symbol";
const isAddress = (text: string) => /^0x[0-9a-f]{40}$/i.test(text);

function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

interface TokenSearchProps {
  /** The main thing on the first page. */
  readonly large?: boolean;
  /** What stands in the field while it's empty. */
  readonly hint?: string | undefined;
}

/** Finds a token by address, symbol or name. */
export function TokenSearch({ large = false, hint = PROMPT }: TokenSearchProps) {
  const router = useRouter();
  const path = usePathname();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const wanted = text.trim();
  const settled = useSettled(wanted, 200);
  const { data, error, isFetching } = useQuery({
    queryKey: ["search", settled.toLowerCase()],
    queryFn: ({ signal }) => getJson<Page<TokenRef>>(paths.search(settled), { signal }),
    enabled: settled !== "",
    staleTime: 30_000,
  });
  const isCurrent = settled === wanted;
  const found = isCurrent ? (data?.items ?? []) : [];
  const nothing = isCurrent && !isFetching && data?.items.length === 0;

  const go = (address: string) => {
    setOpen(false);
    setActive(-1);
    setText("");
    field.current?.blur();
    const target = `/t/${address.toLowerCase()}` as const;
    // See PageLink.
    if (path === VERIFY) window.location.assign(target);
    else router.push(target);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const chosen = found[active] ?? (found.length === 1 ? found[0] : undefined);
    if (isAddress(wanted)) go(wanted);
    else if (chosen) go(chosen.address);
    else {
      field.current?.focus();
      setOpen(true);
    }
  };
  const move = (event: KeyboardEvent) => {
    if (event.key === "Escape") setOpen(false);
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpen(true);
    const step = event.key === "ArrowDown" ? 1 : -1;
    if (found.length > 0) setActive((active + step + found.length + (active < 0 && step < 0 ? 1 : 0)) % found.length);
  };
  const isOpen = open && wanted !== "" && (found.length > 0 || nothing || (isCurrent && error !== null));

  return (
    <search className="relative block">
      <form
        onSubmit={submit}
        onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}
        className={large ? "flex flex-col gap-3 sm:flex-row sm:gap-0" : ""}
      >
        <div
          className={`relative flex flex-1 rounded-control border border-line-strong bg-surface focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-streak ${large ? "min-h-15 sm:border-r-0" : "min-h-11"}`}
        >
          {/*
            The field lies above the icon, so a click there gets into it too. On a phone there's only room for one of
            them, and the words say more.
          */}
          <SearchIcon
            className={`absolute inset-y-0 my-auto hidden text-muted ${large ? "left-4 size-6 sm:block" : "left-3 md:block"}`}
          />
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-label={PROMPT}
            aria-expanded={isOpen}
            aria-controls={`${id}-list`}
            aria-activedescendant={isOpen && active >= 0 ? `${id}-${active}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={hint}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setActive(-1);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={move}
            className={`relative w-full min-w-0 bg-transparent pr-1 text-ellipsis outline-none placeholder:tracking-[-0.015em] ${large ? "pl-4 text-17 sm:pr-3 sm:pl-13" : "pl-3 text-15 md:pr-2 md:pl-11"}`}
          />
        </div>
        {large && (
          <button
            type="submit"
            className="min-h-15 rounded-control border border-streak bg-streak px-7 font-medium text-17 text-on-streak transition-colors duration-150 hover:border-ink hover:bg-ink hover:text-bg"
          >
            Read the pools
          </button>
        )}
        <div
          hidden={!isOpen}
          className="absolute top-full right-0 left-0 z-10 mt-1 min-w-72 border border-line-strong bg-surface shadow-raised"
        >
          <div id={`${id}-list`} role="listbox" aria-label="Tokens" className="max-h-96 overflow-y-auto">
            {found.map((token, index) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the field above has the focus and handles the keys
              <div
                key={token.address}
                id={`${id}-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={index === active}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => go(token.address)}
                className="flex min-h-11 cursor-pointer items-baseline gap-3 border-line border-b px-4 py-2.5 last:border-b-0 hover:bg-bg aria-selected:bg-bg"
              >
                <bdi className="max-w-[45%] truncate font-medium">{token.symbol ?? "No symbol"}</bdi>
                <bdi className="min-w-0 flex-1 truncate text-15 text-muted">{token.name}</bdi>
                <span className="font-mono text-13 text-muted">{shortHex(token.address)}</span>
              </div>
            ))}
          </div>
          <p role="status" className="px-4 py-2.5 text-13 text-muted">
            {isOpen && error !== null && errorText(error)}
            {isOpen &&
              nothing &&
              (isAddress(wanted) ? "There's no token at this address." : "No token found. Try its address.")}
            {isOpen && found.length > 0 && "Anyone can give a token any name, so compare the address."}
          </p>
        </div>
      </form>
    </search>
  );
}
