import java.util.*;
import java.nio.charset.StandardCharsets;
import javax.tools.*;
import com.sun.source.util.JavacTask;
public class ParseSources {
    public static void main(String[] args) throws Exception {
        JavaCompiler java = ToolProvider.getSystemJavaCompiler();
        try (StandardJavaFileManager files = java.getStandardFileManager(null, null, StandardCharsets.UTF_8)) {
            DiagnosticCollector<JavaFileObject> problems = new DiagnosticCollector<>();
            JavacTask parse = (JavacTask) java.getTask(null, files, problems, Arrays.asList("-source","8"), null, files.getJavaFileObjects(args));
            parse.parse();
            for (Diagnostic<?> d : problems.getDiagnostics()) {
                if (d.getKind() == Diagnostic.Kind.ERROR) throw new AssertionError(d);
            }
            System.out.println("Parsed " + args.length + " sources (syntax only)");
        }
    }
}
