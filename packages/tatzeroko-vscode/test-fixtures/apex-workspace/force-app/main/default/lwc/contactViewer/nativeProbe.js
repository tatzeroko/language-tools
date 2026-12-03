//@ts-check

import missing from "@salesforce/apex/ContactController.doesNotExist";
import search from "@salesforce/apex/ContactController.search";
import greeting from "@salesforce/label/c.Greeting";

search({ query: "Smith" });
missing();
greeting.toUpperCase();
