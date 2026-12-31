import { lookOf } from "@/components/ui/look";
import { PageLink } from "./page-link";

/** Where people can go in any case, also before Kireal opens and while its server can't be reached. */
export const AlwaysOpen = () => (
  <>
    <PageLink href="/docs" className={lookOf("secondary")}>
      Docs
    </PageLink>
    <PageLink href="/security" className={lookOf("secondary")}>
      Security
    </PageLink>
  </>
);
