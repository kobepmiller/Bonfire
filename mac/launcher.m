#import <AppKit/AppKit.h>
#import <unistd.h>

// Open one real terminal window. All computation and log access happen
// in the terminal process, which ends when the user quits Bonfire.
int main(void) {
    @autoreleasepool {
        NSBundle *bundle = NSBundle.mainBundle;
        NSString *command = [bundle pathForResource:@"Bonfire" ofType:@"command"];
        if (!command) return 1;
        NSURL *ghostty = [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:@"com.mitchellh.ghostty"];
        if (!ghostty && [NSFileManager.defaultManager fileExistsAtPath:@"/Applications/Ghostty.app"]) {
            ghostty = [NSURL fileURLWithPath:@"/Applications/Ghostty.app"];
        }
        if (ghostty) {
            execl("/usr/bin/open", "open", "-n", "-a", ghostty.path.fileSystemRepresentation,
                  "--args", "--window-width=116", "--window-height=36", "--title=Bonfire",
                  "-e", command.fileSystemRepresentation, NULL);
        }
        execl("/usr/bin/open", "open", "-a", "/System/Applications/Utilities/Terminal.app", command.fileSystemRepresentation, NULL);
        return 1;
    }
}
