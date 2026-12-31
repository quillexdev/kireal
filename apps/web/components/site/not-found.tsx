import { AlwaysOpen } from "./always-open";
import { IfOpen } from "./providers";
import { TokenSearch } from "./token-search";

export function NotFoundText() {
  const others = (
    <div className="flex flex-wrap gap-3">
      <AlwaysOpen />
    </div>
  );
  return (
    <div className="sheet py-18 sm:py-30">
      <h1 className="max-w-[20em] text-30 tracking-[-0.015em] sm:text-42">We couldn't find that page.</h1>
      <div className="mt-8 max-w-[34rem]">
        <IfOpen closed={others} unknown={others}>
          <TokenSearch />
        </IfOpen>
      </div>
    </div>
  );
}
