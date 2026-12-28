// The contract's cases: after each answer the kit's form shows what `cases.json` says every form shows.
import Foundation
import Testing
@testable import LoginKit

private func cases() throws -> JSON {
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../login/cases.json").standardized
    return try JSONDecoder().decode(JSON.self, from: Data(contentsOf: file))
}

@Test func everyCaseShowsWhatTheContractSays() throws {
    var checked = 0
    for one in try cases()["cases"].list {
        for step in one["steps"].list {
            guard let shows = step["form"]["shows"].text, let path = step["call"].text else { continue }
            let got = Shows.after(path, Answer(step["answer"]))
            #expect(got.screen == shows, "\(one["id"].text ?? "") \(path)")
            if let under = step["form"]["under"].text { #expect(got.under == under) }
            checked += 1
        }
    }
    #expect(checked > 120)
}
