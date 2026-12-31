// Package features holds switches for features that ship only in some builds.
//
// Developer builds (`task dev`, `go test`, any build without the production
// tag) include every feature. Production builds leave out the developer-only
// ones unless they are built with the `developer` tag as well, for example
// `task darwin:package EXTRA_TAGS=developer`. Nothing at run time can turn
// them on.
package features
