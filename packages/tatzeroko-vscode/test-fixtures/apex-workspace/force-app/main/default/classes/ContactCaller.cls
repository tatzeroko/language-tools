public with sharing class ContactCaller {
	public static List<Contact> call() {
		return ContactController.search('a');
	}
}
