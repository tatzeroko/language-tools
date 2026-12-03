public class HoverProbe {
	public static String greet() {
		return Label.Greeting;
	}
	public static List<Order__c> big() {
		return [SELECT Id, Total__c FROM Order__c WHERE Total__c > 10];
	}
}
