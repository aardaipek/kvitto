import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { PRODUCT_NAME } from "../product.js";

/** A home folder other than the usual one gets its own containers, volume and hook line. */
export const projectName = (home: string): string =>
  home === join(homedir(), `.${PRODUCT_NAME}`)
    ? PRODUCT_NAME
    : `${PRODUCT_NAME}-${createHash("sha256").update(home).digest("hex").slice(0, 8)}`;
