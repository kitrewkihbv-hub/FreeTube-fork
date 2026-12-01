// Offline compile-only check of the proposed WebKit content rules. It never
// opens a WebView or requests any of the hosts named by the rules.
import Foundation
import WebKit
import Dispatch

if CommandLine.arguments.count != 2 {
    fputs("Expected rules file\n", stderr)
    exit(1)
}
let json: String
do {
    json = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
} catch {
    fputs("Rules file unavailable\n", stderr)
    exit(1)
}
guard let store = WKContentRuleListStore.default() else {
    fputs("Rule store unavailable\n", stderr)
    exit(1)
}
let name = "mactube-embed-offline-\(UUID().uuidString)"
DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
    fputs("Rule compilation timed out\n", stderr)
    exit(1)
}
store.compileContentRuleList(forIdentifier: name, encodedContentRuleList: json) { list, error in
    guard list != nil && error == nil else {
        fputs("Rule compilation failed\n", stderr)
        exit(1)
    }
    store.removeContentRuleList(forIdentifier: name) { removalError in
        guard removalError == nil else {
            fputs("Rule cleanup failed\n", stderr)
            exit(1)
        }
        print("Offline candidate embed content rules compiled and removed")
        exit(0)
    }
}
dispatchMain()
