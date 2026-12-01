public with sharing class TypedController {
	public class Row {
		@AuraEnabled
		public String name;
		@AuraEnabled
		public List<Row> children;
	}

	@AuraEnabled(cacheable=true)
	public static List<Row> rows(Integer size) {
		return new List<Row>();
	}
}
