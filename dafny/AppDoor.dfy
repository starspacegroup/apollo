// The door to the full app, proved, compiled to JS for src/lib/server/appDoor.ts.
//
// The owner, 2026-12-21: "on apollo.starspace.group when logged in as me I should be able
// to see the full app and do everything we can do on the desktop app."
//
// /app passes a request through to the app served on the machine at home (apollod
// crates/apollo-ui/src/serve.rs). That app is the whole fleet's controls, so who gets through
// is the highest-stakes decision on this site. It is made here and nowhere else. Pure: the TS
// works out each fact (is there a session, is it the owner's, is the request a socket) and
// passes it in.

module AppDoorCore {
  datatype Verdict =
    | Proxy          // pass it through to home, with the key
    | Login          // nobody is signed in: go and sign in
    | Forbidden      // signed in, and not the owner; or a verb the app does not have
    | BadOrigin      // a socket asked for by a page on another site
    | Unconfigured   // no address or no key for home: say so, pass nothing

  // signedIn    a session exists (for a socket: the ticket's signature and expiry are good)
  // owner       that session's member id is one of APOLLO_OWNER
  // granted     the member holds a grant or the admin role (deliberately decides nothing)
  // configured  the home address and the key are both set
  // readOnlyVerb  the method is GET or HEAD; the served app has no other
  // socket      the request is a WebSocket handshake
  // sameOrigin  the Origin header names this site exactly
  function Decide(
    signedIn: bool, owner: bool, granted: bool, configured: bool,
    readOnlyVerb: bool, socket: bool, sameOrigin: bool
  ): Verdict {
    if !signedIn then Login
    else if !owner then Forbidden
    else if !configured then Unconfigured
    else if !readOnlyVerb then Forbidden
    else if socket && !sameOrigin then BadOrigin
    else Proxy
  }

  // Nothing reaches home unless the owner is signed in and home is configured.
  lemma OnlyTheOwnerPasses(
    signedIn: bool, owner: bool, granted: bool, configured: bool,
    readOnlyVerb: bool, socket: bool, sameOrigin: bool)
    ensures Decide(signedIn, owner, granted, configured, readOnlyVerb, socket, sameOrigin) == Proxy
            ==> signedIn && owner && configured && readOnlyVerb
  {}

  // No grant, of any level, on any project, opens this door. An admin's role does not either.
  lemma AGrantNeverHelps(
    signedIn: bool, owner: bool, granted: bool, configured: bool,
    readOnlyVerb: bool, socket: bool, sameOrigin: bool)
    ensures Decide(signedIn, owner, granted, configured, readOnlyVerb, socket, sameOrigin)
         == Decide(signedIn, owner, !granted, configured, readOnlyVerb, socket, sameOrigin)
    ensures !owner ==> Decide(signedIn, owner, granted, configured, readOnlyVerb, socket, sameOrigin) != Proxy
  {}

  // A socket is opened only for a page on this site. Another site's page, in the owner's
  // browser, cannot drive the app with the owner's standing.
  lemma ASocketOnlyFromThisSite(
    signedIn: bool, owner: bool, granted: bool, configured: bool,
    readOnlyVerb: bool, sameOrigin: bool)
    ensures Decide(signedIn, owner, granted, configured, readOnlyVerb, true, sameOrigin) == Proxy
            ==> sameOrigin
  {}

  // The owner, signed in, with home configured, asking for a page, always gets through:
  // the door is not closed by accident.
  lemma TheOwnerGetsThePage(granted: bool, sameOrigin: bool)
    ensures Decide(true, true, granted, true, true, false, sameOrigin) == Proxy
  {}

  // And always gets the socket from this site.
  lemma TheOwnerGetsTheSocket(granted: bool)
    ensures Decide(true, true, granted, true, true, true, true) == Proxy
  {}

  // The verdict as a number, for the TS: the datatype's own JS shape is not an interface.
  function Code(v: Verdict): int {
    match v
    case Proxy => 0
    case Login => 1
    case Forbidden => 2
    case BadOrigin => 3
    case Unconfigured => 4
  }

  function DecideCode(
    signedIn: bool, owner: bool, granted: bool, configured: bool,
    readOnlyVerb: bool, socket: bool, sameOrigin: bool
  ): int {
    Code(Decide(signedIn, owner, granted, configured, readOnlyVerb, socket, sameOrigin))
  }

  lemma CodeZeroIsProxy(v: Verdict)
    ensures Code(v) == 0 <==> v == Proxy
  {}
}
