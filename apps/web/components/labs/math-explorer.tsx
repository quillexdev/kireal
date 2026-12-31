"use client";

import type { Value } from "@kireal/engine";
import { useEffect, useRef } from "react";
import { useConfig } from "@/components/site/providers";
import { AddressChip } from "@/components/ui/address";
import { Button } from "@/components/ui/button";
import { CopyTextButton } from "@/components/ui/copy";
import { Section } from "@/components/ui/section";
import type { Status } from "@/lib/api";
import { type Read, readNumber } from "@/lib/inputs";
import { PROOF } from "@/lib/second-engine";
import { networkName, site } from "@/lib/site";
import { hashOf, useUrlState } from "@/lib/url-state";
import { ChoiceField, NumberField } from "./math-field";
import { MATH_FUNCTIONS, MATH_GROUPS, type MathFunction } from "./math-functions";
import { MathResult } from "./math-result";

/** What somebody typed, by the function's name and the input's name. */
type Typed = Readonly<Record<string, string>>;
const keysOf = ({ call }: MathFunction) => call.inputs.map(({ name }) => `${call.name}.${name}`);
const typedFor = (math: MathFunction, typed: Typed) =>
  Object.fromEntries(keysOf(math).flatMap((key) => (typed[key] ? [[key, typed[key]] as const] : [])));
const placeOf = ({ call }: MathFunction) => `function-${call.name}`;

/** Leads to a part of this page. The URL after # belongs to the numbers, so this can't be a link. */
function goTo(math: MathFunction) {
  const place = document.getElementById(placeOf(math));
  if (!place) return;
  place.tabIndex = -1;
  place.scrollIntoView();
  place.focus({ preventScroll: true });
}

type Property = Status["engine"]["properties"][number];

interface MathExplorerProps {
  /** What the build of the second engine proved or tested. */
  readonly properties: readonly Property[];
}

/** Every function of KirealMath, to try with any numbers. The URL keeps them. */
export function MathExplorer({ properties }: MathExplorerProps) {
  const config = useConfig();
  const isOnChain = (config?.contractsReady && config.locksOpen) ?? false;
  const [values, write] = useUrlState();
  const given: Typed = Object.fromEntries(values ?? []);
  const typed: Typed = Object.assign({}, ...MATH_FUNCTIONS.map((math) => typedFor(math, given)));

  // Somebody who follows a link with numbers wants to see them, wherever they are on this long page.
  const hasLooked = useRef(false);
  useEffect(() => {
    if (values === null || hasLooked.current) return;
    hasLooked.current = true;
    const first = MATH_FUNCTIONS.find((math) => keysOf(math).some((key) => values.get(key)));
    if (first && window.scrollY === 0) document.getElementById(placeOf(first))?.scrollIntoView();
  }, [values]);

  return (
    <>
      <p className="measure mt-1 text-muted">
        Kireal's reports, launch curves and vesting come down to these {MATH_FUNCTIONS.length} formulas. Enter your own
        numbers, and your browser runs them with the same engine that makes the reports.
        {isOnChain && (
          <>
            {" "}
            KirealMath, a contract on {networkName}, runs them too, and both have to get the same. It's at{" "}
            <AddressChip value={site.contracts.math} what="KirealMath" />
          </>
        )}
      </p>
      <nav aria-label="Functions" className="mt-8 border-line-strong border-t sm:mt-10">
        <dl>
          {MATH_GROUPS.map(({ title, functions }) => (
            <div
              key={title}
              className="grid grid-cols-1 items-baseline gap-x-12 border-line border-b py-1.5 last:border-b-0 sm:grid-cols-[15rem_minmax(0,1fr)]"
            >
              <dt className="pt-1.5 sm:pt-0">{title}</dt>
              <dd className="flex flex-wrap gap-x-6">
                {functions.map((math) => (
                  <Button key={math.call.name} variant="quiet" onClick={() => goTo(math)}>
                    {math.call.name}
                  </Button>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </nav>
      {/* The longest name needs a bit of the space between the columns. */}
      <div className="lg:[&_h2]:-mr-8">
        {MATH_FUNCTIONS.map((math) => (
          <Section key={math.call.name} id={placeOf(math)} title={math.call.name} note={math.sentence}>
            <MathForm
              math={math}
              typed={typed}
              isOnChain={isOnChain}
              onChange={(changes) => write({ ...typed, ...changes })}
            />
            <Proofs known={properties.filter(({ id }) => math.properties.includes(id))} />
          </Section>
        ))}
      </div>
    </>
  );
}

interface MathFormProps {
  readonly math: MathFunction;
  readonly typed: Typed;
  readonly isOnChain: boolean;
  readonly onChange: (changes: Typed) => void;
}

function MathForm({ math, typed, isOnChain, onChange }: MathFormProps) {
  const { call, inputs } = math;
  const fields = call.inputs.map(({ name, type }, i) => {
    const key = `${call.name}.${name}`;
    const text = typed[key] ?? "";
    const read: Read<Value> | null =
      text === "" ? null : type === "bool" ? { value: text === "true" } : readNumber(type, text);
    return { key, code: `${type} ${name}`, type, text, read, words: inputs[i] };
  });
  const values = fields.flatMap(({ read }) => (read?.value === undefined ? [] : [read.value]));
  const own = typedFor(math, typed);
  const isEmpty = Object.keys(own).length === 0;
  const form = useRef<HTMLDivElement>(null);
  const clear = () => {
    onChange(Object.fromEntries(keysOf(math).map((key) => [key, ""])));
    // The button is about to disappear, and the keyboard would lose its place.
    form.current?.querySelector("textarea")?.focus();
  };
  return (
    <div ref={form} className="flex flex-col gap-6">
      <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
        {fields.map(({ key, code, type, text, read, words }) => {
          const { label = code, hint, meaning, choices } = words ?? {};
          const change = (next: string) => onChange({ [key]: next });
          if (choices) {
            return <ChoiceField key={key} label={label} code={code} choices={choices} value={text} onChange={change} />;
          }
          return (
            <NumberField
              key={key}
              label={label}
              code={code}
              hint={(typeof read?.value === "bigint" && meaning?.(read.value)) || hint}
              error={read?.problem ?? null}
              value={text}
              isSigned={type.startsWith("int")}
              onChange={change}
            />
          );
        })}
      </div>
      {values.length === fields.length ? (
        <MathResult math={math} values={values} isOnChain={isOnChain} />
      ) : (
        <p className="border-line-strong border-l-2 py-1 pl-5 text-muted">
          {fields.some(({ read }) => read?.problem)
            ? "Correct the marked numbers to see the result."
            : "Fill in every field to see the result."}
        </p>
      )}
      {!isEmpty && (
        <div className="flex flex-wrap gap-x-5 gap-y-3">
          <CopyTextButton text={`${site.url}/lab/math#${hashOf(own)}`}>Copy link</CopyTextButton>
          <Button variant="quiet" className="min-w-11" onClick={clear}>
            Clear
          </Button>
        </div>
      )}
    </div>
  );
}

/** What is known about a function beyond the numbers that somebody tries. */
function Proofs({ known }: { readonly known: readonly Property[] }) {
  if (known.length === 0) return null;
  return (
    <dl className="mt-6 text-15">
      {known.map(({ id, statement, status, evidence }) => (
        <div key={id} className="grid gap-x-6 py-1.5 sm:grid-cols-[5rem_minmax(0,1fr)]">
          <dt className="font-medium">{PROOF[status]}</dt>
          <dd className="measure">
            {statement}. <span className="text-muted">Evidence: {evidence}.</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
