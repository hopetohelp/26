import { WorkerEntrypoint } from "cloudflare:workers";
import { supportAccountNames, supportAccount } from "./lib/supportAccount.js";

export { default } from "./index.js";

// Internal Cloudflare binding for the owner's shared support inbox.
export class AccountManagement extends WorkerEntrypoint {
  names(ids) {
    return supportAccountNames(this.env, ids);
  }

  account(selector) {
    return supportAccount(this.env, selector);
  }
}
