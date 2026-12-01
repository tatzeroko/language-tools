//@ts-check

import missing from "@salesforce/apex/ContactController.doesNotExist";
import search from "@salesforce/apex/ContactController.search";

search({ query: "Smith" });
missing();
