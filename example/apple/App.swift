// Never run on Apple hardware. The sample app for iPhone and Mac: the login's screens, then an app behind them.
import SwiftUI
import LoginKit
import LoginUI

/// The example's host. `app` is this app's name in the login's settings: "iphone" or "mac".
private let login: (session: LoginSession, app: String) = {
    #if os(iOS)
    let app = "iphone"
    #else
    let app = "mac"
    #endif
    let store = KeychainStore()
    let client = LoginClient(LoginConfiguration(address: URL(string: "http://app.company.localhost:4701")!, app: app), store: store)
    return (LoginSession(client, store: store), app)
}()

private let options = LoginOptions(returnURL: URL(string: "company-example://login"))

@main struct ExampleApp: App {
    @State private var person: Person?
    var body: some Scene {
        WindowGroup {
            Group {
                if let person { Home(person: person) }
                else { LoginView(session: login.session, options: options) }
            }
            .task {
                await login.session.onChange { who in Task { @MainActor in person = who } }
            }
            #if os(macOS)
            .frame(minWidth: 680, minHeight: 620)
            #endif
        }
    }
}

private struct Home: View {
    var person: Person
    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                Text("Hello\(person.name.map { ", \($0)" } ?? "").")
                Text("Your user id is \(person.user).").textSelection(.enabled)
                NavigationLink("Your account") {
                    AccountView(session: login.session, options: options, webApps: [WebApp(title: "Photos", app: "photos")])
                }
            }
            .padding()
        }
    }
}
