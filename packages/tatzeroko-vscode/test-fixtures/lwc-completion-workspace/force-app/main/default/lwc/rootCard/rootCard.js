import { api, LightningElement } from "lwc";

export default class RootCard extends LightningElement {
	@api title;
	@api recordId;
}
